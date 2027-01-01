import type { SetupState } from './setup.js';
import type { PrText } from './pr-text.js';
import type { UpdateCard, UpdatesState } from './updates.js';
// Types shared by the sidecar and the UI. Status words follow docs/spec.md exactly.

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
/** Every effort level any agent offers, in order. Claude uses the first five; ChatGPT (Codex) adds Ultra on some models. */
export const ALL_EFFORTS: { id: Effort; label: string }[] = [
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra high' },
  { id: 'max', label: 'Max' },
  { id: 'ultra', label: 'Ultra' },
];
/** Claude's five levels. */
export const EFFORTS = ALL_EFFORTS.slice(0, 5);

/**
 * The agent that does a project's or task's work. Claude runs through the Agent SDK or your Claude Code;
 * the others run through their makers' own programs: OpenAI's Codex, xAI's Grok Build, Google's Gemini CLI and Google's Antigravity CLI.
 * OpenCode, OpenRouter and Your own API (any OpenAI- or Anthropic-format URL) all run through OpenCode (opencode.ts).
 */
export type AgentId = 'claude' | 'codex' | 'grok' | 'gemini' | 'antigravity' | 'opencode' | 'openrouter' | 'custom';
export const AGENT_IDS: AgentId[] = ['claude', 'codex', 'grok', 'gemini', 'antigravity', 'opencode', 'openrouter', 'custom'];
/** The AIs that run through OpenCode: its own models, OpenRouter's, and the endpoints you add. */
export const OPENCODE_AGENTS = ['opencode', 'openrouter', 'custom'] as const;
export type OpencodeAgent = (typeof OPENCODE_AGENTS)[number];
export const isOpencodeAgent = (a: unknown): a is OpencodeAgent => OPENCODE_AGENTS.includes(a as OpencodeAgent);
export const DEFAULT_AGENT: AgentId = 'claude';
export const AGENTS: Record<AgentId, { label: string; program: string; maker: string }> = {
  claude: { label: 'Claude', program: 'Claude Code', maker: 'Anthropic' },
  codex: { label: 'ChatGPT', program: 'Codex', maker: 'OpenAI' },
  grok: { label: 'Grok', program: 'Grok Build', maker: 'xAI' },
  gemini: { label: 'Gemini', program: 'Gemini CLI', maker: 'Google' },
  antigravity: { label: 'Antigravity', program: 'Antigravity CLI', maker: 'Google' },
  opencode: { label: 'OpenCode', program: 'OpenCode', maker: 'OpenCode' },
  openrouter: { label: 'OpenRouter', program: 'OpenCode', maker: 'OpenRouter' },
  custom: { label: 'Your own API', program: 'OpenCode', maker: 'you' },
};
export const agentLabel = (a?: AgentId) => AGENTS[a || DEFAULT_AGENT]?.label || 'Claude';
export const isAgent = (a: unknown): a is AgentId => typeof a === 'string' && (AGENT_IDS as string[]).includes(a);

/**
 * What works differently with each agent, for the quiet box under the picker. Read from each program's docs and
 * code (Nov 2026), not from running them: '≈' works another way, '✕' doesn't, '?' not checked yet.
 */
export const AGENT_NOTES: Record<AgentId, { mark: '✓' | '≈' | '✕' | '?'; text: string }[]> = {
  claude: [{ mark: '✓', text: 'Everything in the app works' }],
  codex: [
    { mark: '≈', text: 'Auto mode uses Codex’s own review' },
    { mark: '≈', text: 'Codex’s sandbox decides which commands it asks about' },
    { mark: '?', text: 'Developer mode doesn’t record it yet' },
  ],
  grok: [
    { mark: '≈', text: 'Auto mode uses Grok’s own auto mode' },
    { mark: '?', text: 'Developer mode doesn’t record it yet' },
  ],
  gemini: [
    { mark: '✕', text: 'No auto mode: commands follow Safe ones' },
    { mark: '≈', text: 'Uses your Gemini API key, billed by Google' },
    { mark: '?', text: 'Thinking summaries and helpers not checked yet' },
  ],
  antigravity: [
    { mark: '≈', text: 'Auto mode uses Antigravity’s own auto mode' },
    { mark: '≈', text: 'Uses your Google AI plan, or your Gemini API key' },
    { mark: '?', text: 'Thinking summaries and helpers not checked yet' },
  ],
  opencode: [
    { mark: '≈', text: 'Works without helpers; auto mode follows the app’s rules' },
    { mark: '≈', text: 'Free models, or your OpenCode Console key' },
    { mark: '?', text: 'Developer mode doesn’t record it yet' },
  ],
  openrouter: [
    { mark: '≈', text: 'Runs through OpenCode, without helpers; auto mode follows the app’s rules' },
    { mark: '≈', text: 'Billed per use from your OpenRouter credit' },
    { mark: '?', text: 'Some models handle tools better than others' },
  ],
  custom: [
    { mark: '≈', text: 'Runs through OpenCode, without helpers; auto mode follows the app’s rules' },
    { mark: '≈', text: 'Billed by whoever runs the endpoint' },
    { mark: '?', text: 'The model must support tool calls' },
  ],
};

/** A model an agent offers, read from the agent program. No efforts means the agent picks its own. */
export interface AgentModel {
  id: string;
  label: string;
  efforts: Effort[];
  defaultEffort?: Effort;
  /** Claude Code's short name for it, like "opus", which also picks it. */
  alias?: string;
  /** The program's own default for your sign-in. */
  isDefault?: boolean;
  /** An older model the program still runs (Claude Code lists them by full id): kept usable, left out of menus. */
  older?: boolean;
  /** US dollars per million tokens in and out, when the service lists prices (OpenRouter). */
  price?: { in: number; out: number };
  /** Which of your endpoints it comes from (Your own API), for the menu's headings. */
  group?: string;
}

/**
 * An endpoint under Your own API: any server that speaks OpenAI's Chat Completions or Anthropic's Messages format.
 * Its key, if it needs one, is only in the Keychain (`api:<id>`).
 */
export interface ApiEndpoint {
  id: string;
  name: string;
  baseUrl: string;
  format: 'openai' | 'anthropic';
  /** The model names it offers, from its own list when you added it, or typed in. */
  models: string[];
}

/** An endpoint as Settings shows it. */
export interface ApiEndpointView extends ApiEndpoint {
  key: boolean;
}

/** The models to offer in menus. */
export const menuModels = (list: AgentModel[]): AgentModel[] => list.filter((m) => !m.older);

/** The model an AI runs when none is picked: the one its program calls the default, else the first it offers. */
export const defaultModel = (list: AgentModel[]): AgentModel | undefined => list.find((m) => m.isDefault && !m.older) || menuModels(list)[0] || list[0];

/**
 * Whether a saved model is still one the AI offers: '' (its default) always is, and nothing is known with an empty
 * list. A dated Claude id (claude-haiku-4-5-20251001) counts as the model it dates.
 */
export function stillOffered(list: AgentModel[], id: string | undefined): boolean {
  const w = (id || '').trim();
  if (!w || !list.length) return true;
  const lw = w.toLowerCase();
  const undated = lw.replace(/-\d{8}$/, '');
  return list.some((m) => m.id === w || m.id.toLowerCase() === undated || m.id.toLowerCase().replace(/-\d{8}$/, '') === undated || m.alias === lw || m.label.toLowerCase() === lw);
}

/**
 * The app keeps no model list of its own: models change faster than app updates, and plans differ. Each AI's
 * program says which models your sign-in can use (agents.ts asks it, and again every few minutes), and only that
 * list is offered. Until it has answered, a model of '' means "the AI's own default": nothing is guessed.
 */
export const DEFAULT_EFFORT: Effort = 'medium';

export type Host = 'github' | 'bitbucket' | 'other' | 'none';
export type Face = 'k' | 'r' | 's' | 'p';

export interface Folder {
  path: string;
  name: string;
  isGit: boolean;
  host: Host;
  owner?: string;
  repo?: string;
  /** A plain folder the owner let the bot change (tasks may write in it). Plain folders are read only without it. Git repos ignore it. */
  canChange?: boolean;
}

/** One folder of your home and the folders inside it, for picking from the phone. */
export interface FolderList {
  path: string;
  name: string;
  /** Null at the top of your home folder. */
  parent: string | null;
  isGit: boolean;
  folders: { name: string; path: string; isGit: boolean }[];
}
/**
 * Everything is a bot now: one name, one job, and whatever folders and apps it was given. 'project' only marks
 * ones made before the merge (older iPhones still sort by it); nothing in the app treats the two differently.
 */
export type ProjectKind = 'project' | 'bot';

export interface Project {
  id: string;
  /** Missing on projects made before bots existed: read it as 'project'. */
  kind?: ProjectKind;
  name: string;
  /** What the bot is for, in the owner's words (or saved by the bot once the owner agreed). Sent to it every turn. */
  job?: string;
  face: Face;
  /** Its face, one of the 12 Surfers cat ids (shared/avatars.ts). The store gives older projects one: read it with avatarOf(). */
  avatar?: string;
  /** Optional surfer accessory (shared/avatars.ts). Missing uses the cat breed's default; 'none' draws the cat bare. */
  avatarAccessory?: string;
  folders: Folder[];
  /** Who does the work. Missing on projects made before there was a choice: read it as Claude. */
  agent?: AgentId;
  model: string;
  effort: Effort;
  leadSessionId?: string;
  /** The agent the lead's saved session belongs to, so a switch starts a new session with a recap. */
  leadSessionAgent?: AgentId;
  /** The session that knows it may react with an emoji (REACT_RULE). An older one is told once. */
  reactSession?: string;
  /** What its session was last told about apps with several accounts, so it hears of a change once (accounts.ts). */
  accountsTold?: string;
  /** Tokens every turn of the lead (or bot) used so far, its session's totals, and what the session carries now: as on Task. */
  leadTokens?: TokenUse;
  leadSessionTokens?: SessionTokens;
  leadContext?: number;
  /** The context window of the lead's model, as Claude Code last reported it: as Task.modelWindow. */
  leadModelWindow?: number;
  leadBusy: boolean;
  /** What the lead is doing right now, like "Searching for jobs". Empty while it thinks. */
  leadStep?: string;
  /** Live health of the running lead turn: active, retrying a transient error, slow, or stalled. */
  leadHealth?: RunHealth;
  /** Task and PR news the lead has not been told yet. Sent with your next message. */
  pending: string[];
  /**
   * Requests tasks passed on (hand_to_lead) while the lead's AI couldn't take a turn (out of usage, signed out, not
   * connected). Each goes to the lead as its own turn once its AI can, or you run the lead on another AI.
   */
  heldHandoffs?: HeldHandoff[];
  createdAt: number;
  lastActivity: number;
  lastLine: string;
  /** When you last looked at its chat. Lead replies after this get an unread badge. */
  seenAt?: number;
  /** The sandbox computer its agents use: "local:<id>". Empty means the built-in browser only. */
  computer?: string;
  /** My browser (experimental): sites the owner let this crew member use with their sign-ins, like "linkedin.com". */
  browserSites?: string[];
  /** Ego mode: the ids of the Ego Lite Task Spaces this crew member opened, so its Computer tab shows the right one (ego-watch.ts). */
  egoSpaces?: number[];
  /** Ids of the MCP servers from Settings that this project's agents get. Missing means none. */
  mcp?: string[];
  /** How tasks run shell commands. Missing means DEFAULT_COMMANDS ('all'). */
  commands?: CommandMode;
  /** Commands you picked "Always allow" for, like "npm test". A command matches when it starts with these words. */
  allowCommands?: string[];
  /** Its agents can make images with OpenAI (the make_image tool). Missing means off. */
  images?: boolean;
  /** Which image maker draws for this project (an ImageMakerView id). Missing means your Default from Settings. */
  madeBy?: string;
  /** Where tasks work: their own copy (a git worktree, the default) or straight in your folder. Missing means 'copy'. */
  workIn?: WorkIn;
  /** Setup command per folder path, run in each new copy. Missing means the app's guess from the lock files; '' means none. */
  setup?: Record<string, string>;
  /** Git-ignored files copied into each new copy, relative to the repo root (a * matches in the last part). Missing means any .env files found. */
  copyFiles?: string[];
  /** Keep a task's branch after it is merged. Missing means merged branches are deleted. */
  keepMergedBranches?: boolean;
  /** The workflow from Settings its tasks follow. Missing means none. */
  workflow?: string;
  /** "Sort into files" on Memory: the agent's grouping of the older notes, until you accept or discard it. */
  memorySort?: MemorySort;
  /** Revision of this bot/project's live JSON data store (stored outside state.json). Bumps on every write. */
  dataRev?: number;
  /** Who commits in its folders look like they're from. Missing means your git settings (see CommitAs). */
  commitAs?: CommitAs;
  /** The email GitHub last refused a push for because the account keeps it private (GH007). Cleared when commitAs changes. */
  commitRefused?: string;
  /** Hidden from the active-chats sidebar (created inline for a group, or DM closed by user). Still alive in groups, + New, and ⌘K; sending a direct message clears it. */
  hiddenFromSidebar?: boolean;
  /** When you pinned it to the top of the sidebar; pinned rows keep that order instead of moving with new work. */
  pinnedAt?: number;
  /** You marked it unread, to come back to: a dot on its row until you open it again. */
  unread?: boolean;
  /** No notifications for this crew member (the Dock count and "needs you" in the app still show). */
  muted?: boolean;
  /** Suggestions in its chat you passed over, so none is offered twice. As Task.ideasOffered. */
  ideasOffered?: string[];
  /** The suggestion your newest message followed: its next turn hears whether that was a yes (go-first.ts). */
  offered?: string;
  /** The session that knows the rules on offers and on writing first. An older one is told once. */
  goFirstSession?: string;
  /** Writing to you first (go-first.ts). */
  first?: {
    /** You told it not to. */
    off?: true;
    watches?: Watch[];
    /** The days it last looked and last wrote, "2027-01-12". */
    looked?: string;
    wrote?: string;
    /** What it wrote about already: once for each thing. */
    told?: string[];
  };
}

/** Something a bot looks at for you on a day, by its own idea (schedule_prompt with asked false). */
export interface Watch {
  id: string;
  /** A few words with the date in them, so next month's bill is another thing. */
  about: string;
  /** What to look at, written to make sense on its own. */
  words: string;
  /** When to look, and when it is too late to do anything about it. */
  at: number;
  by?: number;
  notedAt: number;
}

export type WorkIn = 'copy' | 'folder';

/**
 * Who a project's commits are by, for the app's own commits and the agents' alike.
 * git: your git settings (git config user.name/email), filled from GitHub or your Mac when empty.
 * github: your GitHub name and private noreply address. custom: the name and email typed here.
 */
export interface CommitAs {
  use: 'git' | 'github' | 'custom';
  name?: string;
  email?: string;
}

export interface CommitPerson {
  name: string;
  email: string;
}

/** What the Commits as page shows: the setting, what each choice gives, and the identity in use. */
export interface CommitAsView {
  setting: CommitAs;
  /** git config user.name/email in the project's first git folder (global settings included). Empty strings when unset. */
  git: CommitPerson;
  /** Your GitHub name and noreply address, when signed in to GitHub. */
  github?: CommitPerson;
  /** The identity every commit in this project uses now. */
  current: CommitPerson & { from: 'git' | 'github' | 'custom' | 'mac' };
  /** Why the identity is a problem, like GitHub refusing it. Empty when fine. */
  warn?: string;
  /** A softer note, like GitHub possibly refusing a private email. */
  hint?: string;
}

/** What Project settings shows under "Set up each copy". */
export interface CopySettingsView {
  folders: { path: string; name: string; command: string; guess: string; custom: boolean }[];
  copyFiles: string[];
  /** The .env files found, when copyFiles is the app's guess. */
  copyGuess: boolean;
}

/** One task copy on this Mac, for Settings, Storage. */
export interface CopyView {
  path: string;
  folderName: string;
  branch: string | null;
  projectId?: string;
  projectName?: string;
  taskId?: string;
  taskTitle?: string;
  status?: TaskStatus;
  /** Left behind: its task is done or gone. Safe to remove; the branch stays. */
  leftover: boolean;
  mb?: number;
}

/**
 * all: every command runs on its own. auto: Claude Code's auto mode decides, and asks when unsure. safe: read-only
 * commands run on their own. ask: every command asks. In every mode, commands that can't be undone (a force push,
 * git reset --hard, rm -rf outside the working folder) ask first: see riskyCommand.
 */
export type CommandMode = 'all' | 'auto' | 'safe' | 'ask';
/** What a project without a choice uses. */
export const DEFAULT_COMMANDS: CommandMode = 'all';
export const COMMAND_MODES: { id: CommandMode; label: string; note: string }[] = [
  { id: 'all', label: 'Run everything', note: 'Every command runs on its own. Only ones that can\'t be undone, like a force push or deleting folders, ask you first.' },
  { id: 'auto', label: 'Auto', note: 'Like Claude Code\'s auto mode: a check model decides each command and asks you only when unsure. Each check uses a few extra tokens.' },
  { id: 'safe', label: 'Safe ones', note: 'Commands that only read, like git log, ls or grep, run on their own, pipes included. Anything that changes files, installs or pushes asks you.' },
  { id: 'ask', label: 'Ask every time', note: 'Every command waits for you, unless you always allowed it below.' },
];

/** The four status words, stored as ids. 'done' is shown as Resolved; the stored id stays, so the phone and old data keep working. */
export type TaskStatus = 'working' | 'needs' | 'ready' | 'done';
export const STATUS_LABEL: Record<TaskStatus, string> = {
  working: 'Working',
  needs: 'Needs you',
  ready: 'Ready',
  done: 'Resolved',
};

export interface Worktree {
  folderPath: string;
  folderName: string;
  /** The task's own copy (a git worktree), now in <your repo>/.surfers/worktrees/<name> (.ao/worktrees before the rename to Surfers). Older tasks have it in the app's data folder. With inPlace, your folder itself. */
  path: string;
  baseBranch: string;
  baseCommit: string;
  merged: boolean;
  /** The branch this copy is on, when it differs from the task's (older tasks leave it out). */
  branch?: string;
  /** The copy was removed after the task ended. Its work stays on the branch. */
  removed?: boolean;
  /** The task works straight in your folder: no copy, no branch of its own. */
  inPlace?: boolean;
  /** Files you had changed and not committed in your folder when the copy was made. They aren't in the copy. */
  leftOut?: string[];
  /** Files the task has changed so far, committed or not. Updated after each turn. The first CHANGED_MAX (300) only. */
  changed?: string[];
}

/** Getting a task copy ready: the files copied in and the setup command run. */
export interface CopySetup {
  folderName: string;
  copied: string[];
  command?: string;
  ok?: boolean;
  seconds?: number;
  /** The last lines the command printed, when it failed. */
  output?: string;
  /** Still running. */
  running?: boolean;
  /** Set up without running the command: node_modules was cloned from your folder, or from an earlier task copy, whose lock file is the same (worktree-setup.ts). */
  cloned?: boolean;
}

/** Another open task in the same project that changed some of the same files. */
export interface TaskOverlap {
  taskId: string;
  title: string;
  files: string[];
}

export interface Question {
  id: string;
  /** form: the agent opened a form in the chat (see FormState); computer: sign-in/2FA handoff on a sandbox. */
  kind: 'question' | 'permission' | 'error' | 'form' | 'computer';
  text: string;
  options: string[];
  /** For permission questions: the command or path, shown in mono. For computer handoffs: what to do on screen. */
  detail?: string;
  /** For kind 'form': the id of the chat message that holds the form. */
  formId?: string;
  /** For kind 'computer': which sandbox the owner should take over. */
  computer?: { key: string; name: string; site?: string };
  /** Asked about a workflow step the task couldn't finish: its options include Skip this step. */
  step?: boolean;
  /** For kind 'error': the task stopped because this AI's sign-in expired (or its key was refused). The card offers Sign in. */
  signIn?: AgentId;
  /** For kind 'error': this AI's program is too old to run. The task carries on by itself once it's updated. */
  update?: AgentId;
}

// ---------- forms ----------

/** The kinds of field an agent can put in a form. Each answer's value has a fixed shape, see FormValue. */
export const FORM_FIELDS = ['text', 'long', 'choice', 'multi', 'yesno', 'number', 'money', 'phone', 'address', 'duration', 'date'] as const;
export type FormFieldType = (typeof FORM_FIELDS)[number];

/**
 * An answer's value, by field type:
 * text, long, phone, date (YYYY-MM-DD), choice: string. multi: string[]. yesno: boolean. number: number.
 * money: { min, max, per }. duration: { amount, unit }. address: { street, city, state, postcode }.
 */
export type FormValue = string | number | boolean | string[] | Record<string, string | number | null>;

export interface FormQuestion {
  /** Short and unique in the form, like "phone". Answers come back under it. */
  id: string;
  label: string;
  type: FormFieldType;
  /** One line under the label: why it's asked, what format. */
  help?: string;
  /** choice and multi: the options. */
  options?: string[];
  /** choice and multi: also offer "Other" with a text box. */
  other?: boolean;
  /** choice: the option the agent recommends, marked "Recommended". */
  recommended?: string;
  /** The agent's guess, filled in with a dashed outline until you change it. */
  guess?: FormValue;
  /** Where the guess came from, like "from your CV". */
  guessSource?: string;
  /** Tap-to-fill values, for things the agent shouldn't guess (like pay). */
  suggestions?: { label: string; value: FormValue }[];
  optional?: boolean;
  /** Also offer "Prefer not to say", for questions where declining makes sense. */
  preferNot?: boolean;
  /** money: the currency, like "NZD". */
  currency?: string;
  /** money: per year, per month, or let you pick. */
  per?: 'year' | 'month' | 'either';
  /** yesno: a text box that opens when you answer Yes. */
  followup?: string;
}

export interface FormSection {
  title: string;
  questions: FormQuestion[];
}

/** What an agent asks for with ask_form. Each section is one step. */
export interface FormSpec {
  title: string;
  intro?: string;
  sections: FormSection[];
}

/**
 * One answer. skipped: not now, leave it blank. prefer_not: use the decline option on forms.
 * unanswered: left empty when you sent the form.
 */
export interface FormAnswer {
  status: 'answered' | 'skipped' | 'prefer_not' | 'unanswered';
  value?: FormValue;
  /** yesno: what you typed in the follow-up box. */
  detail?: string;
  /** You sent the agent's guess unchanged. */
  keptGuess?: boolean;
}

/** A field as you are filling it in: values may still be half-typed strings. Kept on the Mac so the phone sees the same draft. */
export interface FormDraftAnswer {
  status?: 'skipped' | 'prefer_not';
  value?: unknown;
  detail?: string;
  /** Still the agent's guess: you haven't changed it. */
  guess?: boolean;
}

export interface FormState {
  spec: FormSpec;
  /** withdrawn: the agent asked a newer form in the same chat. dismissed: you replied in chat instead of submitting. */
  status: 'open' | 'sent' | 'withdrawn' | 'dismissed';
  draft?: Record<string, FormDraftAnswer>;
  /** Which step you were on, so the phone and the Mac open on the same one. */
  step?: number;
  answers?: Record<string, FormAnswer>;
  sentAt?: number;
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  brief: string;
  /** Who does the work. Missing on tasks made before there was a choice: read it as Claude. */
  agent?: AgentId;
  model: string;
  effort: Effort;
  status: TaskStatus;
  busy: boolean;
  /**
   * What the app itself is doing for this task right now, after or around the agent's turn ("Saving the work",
   * "Checking pull request #12"). Shown as a live line with moving dots, so no step happens silently. Cleared when done.
   */
  appStep?: string;
  /** Live health of the running task turn: active, retrying a transient error, slow, or stalled. */
  liveHealth?: RunHealth;
  line: string;
  /**
   * Tool steps, like "Read engine.ts", for a task without runs (made before them). Runs hold every step now, so a
   * task with runs keeps only its latest here (for its card), and a resolved one none.
   */
  steps: string[];
  /** When it last used its computer (a computer_ tool). The app says it's "using" the computer only shortly after. */
  computerAt?: number;
  branch: string;
  dir: string;
  folders: string[];
  worktrees: Worktree[];
  sessionId?: string;
  /** The agent the saved session belongs to, so a switch starts a new session with a recap. */
  sessionAgent?: AgentId;
  /** The session that knows it may react with an emoji (REACT_RULE). An older one is told once. */
  reactSession?: string;
  /** What its session was last told about apps with several accounts, so it hears of a change once (accounts.ts). */
  accountsTold?: string;
  /** After a move to another AI: 'full' hands the new AI the whole conversation instead of the short handover. Cleared once it ran. */
  handover?: 'full';
  /** Tokens every turn of this task used so far. */
  tokens?: TokenUse;
  sessionTokens?: SessionTokens;
  /** How many tokens its session carries now: what each further call reads again. Drops when Claude Code summarises it. */
  context?: number;
  /** The context window of its model, as Claude Code last reported it. The meter caps the app's window at this. */
  modelWindow?: number;
  question?: Question;
  summary?: string;
  /** The pull request description its agent wrote (open_pr, merge or finish), used for every pull request it opens. */
  prText?: PrText;
  /** Old tasks only: every command was allowed for the rest of the task. New tasks use the project's allowCommands. */
  allowShell: boolean;
  /** Tools other than commands you allowed for the rest of this task ("Allow for this task"). */
  allowedTools?: string[];
  createdAt: number;
  updatedAt: number;
  /** When it last finished (called finish): it became Ready, or Done straight away when there was nothing to merge. */
  readyAt?: number;
  /**
   * When you reopened it (wrote to it after it was Resolved). Until you close it again (Mark it done, close it, or
   * merging its new work) it stays open: finishing with nothing new to merge leaves it Ready, not Resolved.
   */
  reopenedAt?: number;
  /**
   * Its work is all settled but it stays Ready, so you can still find it and send follow-ups: every pull request
   * merged (or closed), or it finished with nothing to merge. Its copies are gone. It resolves when you say so, or
   * by itself after a few quiet days (never when you reopened it). Writing to it again clears this.
   */
  settled?: { kind: 'merged' | 'closed' | 'finished'; at: number };
  /** It was resolved by itself after its quiet days, so no Resolved notification. */
  autoResolved?: boolean;
  /** True while this resolved task's message history lives on disk under archive/<id>.json (restored on open). */
  archived?: boolean;
  /** When it last said something to you: a reply, a question, a form, or something it made. Missing on older tasks. */
  repliedAt?: number;
  /** When you last opened it. Ready after this means an unread badge. */
  seenAt?: number;
  /** What the task left behind when it finished, shown at the end of its thread. */
  report?: TaskReport;
  /** Whether it changed anything in your repos or opened a pull request. False means there is nothing to review. Missing on older tasks. */
  hasChanges?: boolean;
  /** Getting each copy ready, per repo. Missing on older tasks and tasks with no repo. */
  setup?: CopySetup[];
  /** Other open tasks that changed some of the same files. */
  overlaps?: TaskOverlap[];
  /** Works straight in your folder (no copy). It waits while another such task in the same folder is still going. */
  inPlace?: boolean;
  /** For an inPlace task that is waiting: the task it waits for. */
  waitingFor?: string;
  /** The workflow it follows, copied when it started, and how far it got. */
  workflow?: TaskWorkflow;
  /** Memory files the lead attached when it started the task, loaded in full into its prompt: "design/rules.md", or "shared:git/rules.md". */
  memory?: string[];
  /** The lead started it for a request this other task passed on (hand_to_lead). It can't pass that back before you write to it. */
  handedFrom?: string;
  /** Fixed and left: what the task has done and what is still open, kept by the agent with update_checklist. Each call replaces the whole list. */
  checklist?: ChecklistItem[];
  /** What to do next, at most two: the step for its pull request (the app's, from its real state) and one idea of the agent's. Shown as the Next card under its last reply; gone once you write or it works again. */
  nextSteps?: NextStep[];
  /** The agent's idea in nextSteps, kept while the app itself starts a turn (a job reporting back), until you write. */
  nextIdea?: NextStep;
  /** Ideas you saw and passed over or took, so none is offered twice. */
  ideasOffered?: string[];
  /** It changed files but said there is nothing to merge, so no pull request step is offered. */
  nothingToMerge?: true;
  /** Set when this task was spawned by a scheduled routine. */
  routineId?: string;
  /** True when a routine run finished with nothing new to report (suppresses unread badge and notifications). */
  quiet?: boolean;
  /** True when a routine locked this run to read-only (safe commands only). */
  readOnly?: boolean;
  /** Its bot's part in a group thread: the thread, and the plan step it does (when the group planned one). */
  threadId?: string;
  planItemId?: string;
  /**
   * The owner's message in the bot's chat this task came from. The bot chat hangs the task under it as a thread,
   * like a group's post (shared/bot-threads.ts). Missing on older tasks: the chat falls back to the message before its card.
   */
  fromMessageId?: string;
  /**
   * What the app tells the agent at the start of its next turn, then forgets: things that changed under it, like a
   * repo the owner removed from the crew member (Remove anyway).
   */
  notices?: string[];
}

/** One line of a task's Fixed and left list. */
export interface ChecklistItem {
  text: string;
  done: boolean;
}

/** How far an AI's program has got while it installs. */
export interface InstallProgress {
  percent?: number;
  since?: number;
  note?: string;
}

/** One step on a task's Next card. Tapping it sends label as the owner's message. At most one is recommended: the first. */
export interface NextStep {
  label: string;
  line?: string;
  recommended?: boolean;
}

// ---------- workflows ----------

/**
 * What a step needs before the task may move past it. Every part is the owner's choice; the app
 * checks what it can: an image exists, a command passes, a link looks like one, or (custom) the
 * agent says how it did it and the owner checks.
 */
export interface StepProof {
  screenshots?: boolean;
  /** A command the app runs itself in the task's copy. It must exit with 0. */
  command?: string;
  link?: boolean;
  /** Something else, in the owner's words. The agent answers it; the owner checks it in review. */
  custom?: string;
}

export interface WorkflowStep {
  id: string;
  title: string;
  /** What to do, in the owner's words. */
  text?: string;
  proof?: StepProof;
}

/** A way of working the owner wrote once in Settings. Projects and bots pick one; their tasks follow it. */
export interface Workflow {
  id: string;
  name: string;
  steps: WorkflowStep[];
  createdAt: number;
  updatedAt: number;
}

export type TaskStepState = 'todo' | 'live' | 'done' | 'skipped';

/** One workflow step in a task, with the proof it handed in. */
export interface TaskStep extends WorkflowStep {
  state: TaskStepState;
  startedAt?: number;
  endedAt?: number;
  /** Screenshots, relative to the task's folder (under .proof/). */
  shots?: string[];
  /** The proof command's last run. */
  ran?: { ok: boolean; running?: boolean; output?: string; seconds?: number; at: number };
  link?: string;
  /** The link is a pull request this task opened. */
  linkChecked?: boolean;
  /** The agent's answer to a custom proof. */
  note?: string;
  /** The last time the app sent the agent back for missing proof: what was missing. */
  sentBack?: string;
}

export interface TaskWorkflow {
  id: string;
  name: string;
  steps: TaskStep[];
}

/** What a task left behind when it finished. */
export interface TaskReport {
  /** Files it wrote in its own folder, outside your repos. Paths are relative to that folder. */
  files: { path: string; size: number }[];
  /** How many notes it left for memory. */
  notes: number;
  /** The agent said part of the work failed or is missing. */
  incomplete?: string;
  /** It only made something to look at, but saved it in a repo: how many files it added there. They're copied into its folder (listed in files) and stay on its branch; there's nothing to merge. */
  addedToRepo?: number;
}

/** An agent's emoji as your message shows it. */
export interface ShownReaction {
  id: string;
  at: number;
  emoji: string;
  /** In a group: whose it is. */
  botId?: string;
  /** The promised reply: what it waits for, or where it is. */
  line?: { state: 'waits' | 'came' | 'lost'; text: string; to?: string };
}

/** What a promised reply waits for (server/reactions.ts). */
export interface ReactLater {
  what: 'job' | 'task' | 'checks' | 'schedule';
  /** The job, task, pull request or scheduled prompt. */
  id: string;
  /** "Replies when the checks finish", under your message. */
  line: string;
  /** A scheduled reply's time, which each screen writes its own way. */
  when?: number;
  /** The app stops waiting then, and has the agent say where it stands. */
  until: number;
  /** What it waited for is over. */
  endedAt?: number;
  /** The app woke the agent for it. */
  wokeAt?: number;
  /** The reply, once it came. */
  came?: string;
  /** No reply will come: 'lost' when the agent stayed silent, 'closed' when its task was resolved. */
  over?: 'lost' | 'closed';
}

export interface Message {
  id: string;
  projectId: string;
  /** The key it was sent with (a tapped suggestion's, or a phone's retry), so the same one is never taken twice. */
  idempotencyKey?: string;
  /** Empty for the lead chat. */
  taskId?: string;
  role: 'user' | 'assistant' | 'system' | 'card' | 'run' | 'image' | 'form' | 'artifact' | 'memory' | 'routine' | 'data' | 'access' | 'talk';
  text: string;
  /** For role 'card': the task shown. */
  cardTaskId?: string;
  /**
   * For role 'card' in a lead or bot chat: the lead sent this task a message (message_task) rather than starting it.
   * 'reopened' when the task was Resolved and reopened, 'sent' otherwise. The chat tags the task's row with it.
   */
  cardSent?: CardSent;
  /** For a cardSent card: your message the lead was answering, so the task hangs under it like a started one. */
  cardFrom?: string;
  /** For role 'run': what the agent did during one turn, in phases. */
  run?: Run;
  /** For role 'user': files you attached. For role 'image': the image an agent made (text is its prompt). For role 'artifact': the page itself. */
  attachments?: Attachment[];
  /** For role 'image': what made it. */
  /** Who drew an image message: 'chatgpt' or 'key' (OpenAI), or an image maker id such as 'local:h3-image'. */
  madeBy?: string;
  /** The maker's name when the image was made, for its caption. */
  madeByName?: string;
  /** Developer mode: the recording of the turn this reply ended, for the Inspector. */
  rec?: string;
  /** For role 'memory', which only a server from before 2026-12-31 sends: the chats leave it out. */
  memory?: MemoryChange;
  /** For role 'artifact' (text is its title): a page, document or picture an agent showed you. */
  artifact?: ArtifactInfo;
  /** For role 'form': the questions an agent asked, your draft, and what you sent. */
  form?: FormState;
  /** For role 'system': the lead or bot was cut off when the app closed. The chat offers Continue. */
  resume?: boolean;
  /** For role 'system': the project's AI couldn't take your message. The chat offers the AIs you have connected. */
  blocked?: AgentBlock;
  /** For role 'user': kept until an AI can take it, then sent by itself. */
  waiting?: boolean;
  /**
   * For role 'assistant': the agent reacted to your message `to` instead of replying; text is the emoji. Chats draw it
   * on that bubble (shared/reactions.ts). later: a real reply is still to come.
   */
  react?: { to: string; later?: ReactLater };
  /** In a window only, never saved: the reactions this message shows (drawReactions). */
  shows?: ShownReaction[];
  /** For role 'assistant': the emoji you put on it. The agent hears of it with your next message (yoursTold). */
  yours?: string;
  yoursTold?: true;
  /** For role 'user': 'queued' (single tick) until the agent starts reading it, then 'read' (double tick). Missing on older messages (treat as read unless waiting). */
  delivery?: MessageDelivery;
  /**
   * You wrote it while the agent worked, and it has no answer yet (shared/live.ts): given to the running turn ('sent'),
   * not taken by it, so it goes with the next one ('held'), or read. Gone once the agent answered (live-chats.ts).
   */
  midTurn?: 'sent' | 'held' | 'read';
  /**
   * For role 'assistant': a progress note, text the agent wrote mid-turn with more tool calls after it
   * ("Now writing the server side."). Chats fold it into the turn's "Worked for …" row (shared/progress.ts).
   */
  progress?: true;
  /**
   * With progress: words for you while long work goes on (what it does first, a phase that ended), so chats show it
   * where it was said instead of folding it (server/telling.ts). Still a note: never unread, notified or the answer.
   */
  told?: true;
  /**
   * For role 'run' or 'assistant' in a lead or bot chat: part of a turn that only started tasks hanging under your
   * message, whose cards already say so (quietTurn in shared/bot-threads.ts). Chats leave it out; it never counts as
   * unread or notifies. Kept for the record. For role 'system': a line that said nothing you needed (server/quiet-lines.ts).
   */
  quiet?: true;
  /**
   * For role 'system' in a task chat: a line about a request the task passed to its lead (hand_to_lead).
   * 'passed' when it went; then 'started' (taskId: the task the lead started) or 'replied' (the lead answered in its chat).
   * A tap opens that task, or the lead chat.
   */
  handoff?: Handoff;
  /** For role 'assistant' in a lead or bot chat: the step it suggests, checked by the app and gone once it's done or you write. */
  next?: NextStep[];
  /** For role 'assistant' in a lead or bot chat: nobody asked, the bot wrote first (go-first.ts). */
  first?: true;
  /** For role 'assistant' in a lead or bot chat: this reply answers a request a task passed on. */
  fromTask?: { id: string; title: string };
  /**
   * For role 'assistant' in a crew's own chat: the crew telling you about work it started there (fromTask says which),
   * written by the app, not the AI. 'done' when the work finished (text is its summary), 'ask' when it waits on you
   * (ask: the question's id, or 'pick' when it waits on your pick of the options it showed). The chat draws an 'ask'
   * with the question while it still waits (shared/crew-chat.ts). Never counts as unread: the task's own state does.
   * 'said': in a plain chat (a crew with no repo, chatShape) there is no task to open, so text is what the task's turn
   * ended on, in full; there 'said' and 'done' read as the crew's own replies and do count as unread.
   */
  news?: CrewNews;
  /** For role 'routine': a compact card in chat confirming a created or updated routine. */
  routine?: RoutineCardInfo;
  /** For role 'data': a write to this bot/project's live data store, with one-tap Undo. */
  dataChange?: DataChange;
  /** In a window only, never saved: every change of the turn, on its first one (shared/data-line.ts). */
  changes?: DataStep[];
  /** For role 'system': a pull request's one line, which changes as it goes (shared/pr-line.ts). text is the whole line. */
  pr?: PrLine;
  /** For role 'access': the bot asked for a folder, an app, a computer or images, and what you did about it. */
  access?: AccessAsk;
  /** For role 'talk': one crew asked another crew a question (ask_crew), and its answer. In both crews' chats. */
  talk?: CrewTalk;
  /**
   * Group messages: projectId is the group's id, groupId says so, and threadId is the thread (every group message is
   * in one). botId is the bot that wrote it; missing on your messages and the group's own (the coordinator).
   */
  groupId?: string;
  threadId?: string;
  botId?: string;
  /** For role 'assistant' from a lead or task (and its thread posts): the AI and model that wrote it, as they were then. Missing on older replies. */
  by?: ModelStamp;
  /** For role 'system': a bot moved to another model or AI. The chat shows from → to with the AIs' logos. */
  switched?: ModelSwitch;
  /** For role 'system': the app sent this to the agent, not you (shared/app-sent.ts). text is one plain line of it. */
  app?: AppSent;
  /** For role 'user': you scheduled it, and this is when it ran or the task it waited for. */
  scheduled?: { at?: number; after?: string };
  at: number;
}

/** A pull request's line in a task's chat: which one, and how its text is drawn. */
export interface PrLine {
  /** PullRequest.id, or 'old:…' for a line from before that names one no longer followed. */
  id: string;
  /** The start of text, drawn bolder: "#42", or "#42 needs you.". */
  head: string;
  /** The whole reason, which the line opens to. */
  more?: string;
  /** It stopped and waits on you: head is red. */
  needs?: true;
}

/** One change to the live data, as its line opens to it. id is its message, for Undo. */
export interface DataStep {
  id: string;
  change: DataChange;
}

/** Something the app sent an agent in a chat that you didn't write. */
export interface AppSent {
  /** 'job': a background job's report. 'note': the main chat wrote to a task. 'followup': the agent set it for itself. */
  kind: 'job' | 'note' | 'followup';
  job?: JobReport;
  /** For 'note': the crew member that sent it. */
  from?: string;
  /** For 'note' and 'followup': the words, as sent. */
  words?: string;
  /** For 'followup': when it was set for. */
  at?: number;
}

/** What a background job's report shows. The agent got more: the log's path and up to 120 lines. */
export interface JobReport {
  id: string;
  label: string;
  /** 'running': it ran long or printed nothing for a while, so the agent was asked to look. */
  state: 'passed' | 'failed' | 'stopped' | 'running';
  ms: number;
  exitCode?: number;
  /** The last lines it printed. */
  tail?: string;
  /** The agent changed files after it started, so it says nothing about the code as it is now. */
  old?: true;
  /** You pressed Stop job, not the agent. */
  byYou?: true;
  /** The run (activity row) of the turn that got this report, which shows it. */
  runId?: string;
}

/** Which AI and model wrote a reply. */
export interface ModelStamp {
  agent: AgentId;
  /** '' is the AI's default model. */
  model: string;
  effort?: Effort;
  /** The model's name when it ran, for older replies whose model has left the AI's list. */
  label?: string;
}

export interface ModelSwitch {
  /** The bot that moved (a task's project). */
  botId: string;
  taskId: string;
  from: ModelStamp;
  to: ModelStamp;
}

/** What a bot can ask for in its chat. The app knows nothing about roles: a bot asks for what its work needs. */
export type AccessKind = 'folder' | 'app' | 'computer' | 'images';

export interface AccessAsk {
  kind: AccessKind;
  /** Why it needs it, in a line, shown on the card. */
  why: string;
  /** For kind 'app': the app it named, like "Google Sheets". */
  app?: string;
  /** For kind 'folder': a folder it suggested, if it knows one. */
  path?: string;
  status: 'open' | 'given' | 'declined';
  /** What you gave it, in a few words: "Finance 2026 (can change files)". */
  given?: string;
}

/**
 * One crew asking another (ask_crew). The asked crew only answers, from its memory, files, Apps and recent chat, in
 * one quick turn; it never starts work. The same talk shows in both chats: 'asker' in the chat (or task) that asked,
 * 'asked' as a quiet line in the other crew's chat, which never counts as unread.
 */
export interface CrewTalk {
  /** Shared by the two messages of one talk. */
  id: string;
  side: 'asker' | 'asked';
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  ask: string;
  answer?: string;
  state: 'asking' | 'answered' | 'failed';
  doneAt?: number;
}

// ---------- groups ----------

/** A chat with several bots. Every message you post starts a thread; the bots work on it together. */
export interface Group {
  id: string;
  name: string;
  /** What the group is for, in your words. Optional. */
  about?: string;
  /** The bots in it, by project id, in the order you picked them. */
  members: string[];
  createdAt: number;
  lastActivity: number;
  lastLine: string;
  seenAt?: number;
  /** As on a crew member: pinned to the top of the sidebar, and marked unread by you. */
  pinnedAt?: number;
  unread?: boolean;
  /** The group's live data store revision (its Apps' data); bumps on every write so open Apps refresh. */
  dataRev?: number;
}

/** One step of a thread's plan: one bot owns it, so two bots never do the same thing. */
export interface PlanItem {
  id: string;
  botId: string;
  text: string;
  /** Steps that must be done first, by id. */
  after?: string[];
  /** The bot's task doing it, once started. */
  taskId?: string;
  state: 'todo' | 'live' | 'done';
  /** The model you asked this step to run on, as the coordinator read your message. */
  model?: { agent: AgentId; model: string; effort?: Effort };
}

/** Your message in a group and everything the bots did about it. */
export interface Thread {
  id: string;
  groupId: string;
  /** Short name from your message, for the sidebar. */
  title: string;
  createdAt: number;
  lastActivity: number;
  lastLine: string;
  seenAt?: number;
  /** The group's plan, when it planned one (no plan when you @mentioned bots yourself). */
  plan?: PlanItem[];
  /** Bot-to-bot hand-offs and extra starts so far, and how many it may take before it asks you. */
  steps: number;
  stepLimit: number;
  /** The coordinator's session for this thread, and its tokens. */
  coordSessionId?: string;
  coordTokens?: TokenUse;
  coordBusy?: boolean;
  /** The group stopped to ask you something (only: keep going after the step limit). */
  question?: { text: string; options: string[] };
  /** What was held back when the limit hit, sent on when you allow more steps. */
  held?: { from?: string; to: string; text: string }[];
  /** You stopped it. Nothing new starts until you write again. */
  stopped?: boolean;
  /** The coordinator posted its summary after every step was done. */
  summarized?: boolean;
}

export type MessageDelivery = 'queued' | 'read';

/** How the lead reached a task it didn't start (Message.cardSent): it reopened a Resolved one, or sent an open one a message. */
export type CardSent = 'reopened' | 'sent';

/**
 * Message.news: the crew telling you its work is done, or waits on you. 'said': in a plain chat (shared/crew-chat.ts
 * chatShape), what a task's turn ended on, in full, since there is no task to open.
 */
export interface CrewNews {
  kind: 'done' | 'ask' | 'said';
  ask?: string;
}

/** When a queued prompt should run: 'next' after the current turn, 'scheduled' at runAt, 'after_task' when another task finishes, or 'paused' until resumed. */
export type QueuedPromptKind = 'next' | 'scheduled' | 'after_task' | 'paused';

/** A prompt waiting in a chat's queue tray (survives restarts; can be edited, promoted with Send now, or cancelled). */
export interface QueuedPrompt {
  id: string;
  projectId: string;
  /** Empty for the lead chat. */
  taskId?: string;
  text: string;
  attachments?: Attachment[];
  kind: QueuedPromptKind;
  /** For kind 'scheduled': epoch ms when it should run. */
  runAt?: number;
  /** For kind 'after_task': task id to wait for. */
  afterTaskId?: string;
  /** True after Stop or a restart: stays visible in the tray until you press Resume or Send now. */
  paused?: boolean;
  /** Optional dedup key from a client (e.g. phone offline outbox retry). */
  idempotencyKey?: string;
  /** The app or an agent put it here, not you. The tray leaves these out while they are next in line. */
  app?: AppSent;
  /** What the agent gets, when that is more than text says (a job's full report). */
  prompt?: string;
  /** You scheduled it: kept for the message it becomes when it has to wait for a turn. */
  scheduled?: Message['scheduled'];
  /** You said "After this": it waits for the running background jobs too, not only for the turn. */
  afterJobs?: true;
  createdAt: number;
}

export interface Handoff {
  kind: 'passed' | 'started' | 'replied';
  taskId?: string;
  /** On 'passed': the lead's AI can't take it yet (why, and when its limit resets). Gone once the request goes through. */
  wait?: AgentBlock;
}

/** A request a task passed to the lead, kept until the lead's AI can take a turn (Project.heldHandoffs). */
export interface HeldHandoff {
  taskId: string;
  title: string;
  /** The lead's prompt for it (handoffMessage). */
  text: string;
  /** The task's 'Passed to …' line, which shows the wait. */
  messageId: string;
  at: number;
}

/** An artifact in the chat. The window and the phone open a new one by themselves. */
export interface ArtifactInfo {
  /** The agent showed a newer one with the same title in this chat since. */
  old?: boolean;
  /** The file it was copied from, when the agent passed a path. */
  from?: string;
  /**
   * An App: a page you come back to, which keeps its own data (the bot's live store). It belongs to its bot rather
   * than one chat, so `old` is set across all the bot's chats, and the Apps pill and bot page list it (shared/apps.ts).
   */
  app?: boolean;
  /** For an App: the emoji on its icon, picked by the agent. */
  icon?: string;
  /**
   * For an App made in a group thread: the group it belongs to. Its data is the group's store, every crew member in the
   * group can use it, and it shows in the group's Apps, not on the bot's page (shared/apps.ts).
   */
  groupId?: string;
}

/** A write to this bot/project's live JSON data store, shown as a quiet undoable line in chat. */
export interface DataChange {
  entryId: string;
  collection: string;
  summary: string;
  rev: number;
  undone?: boolean;
  /** Whose store it changed, when not the message's own bot: a group id or a teammate's bot id. */
  store?: string;
}

/** Snapshot of a bot/project's live JSON store (stored outside state.json). */
export interface DataStoreSnapshot {
  rev: number;
  updatedAt: number;
  collections: Record<string, unknown>;
}

export type DataMutationOp = 'upsert' | 'patch' | 'delete' | 'set' | 'remove';

/** One write to a bot/project's live JSON data store (from an agent tool or directly from an artifact). */
export interface DataMutation {
  collection: string;
  op: DataMutationOp;
  items?: Record<string, unknown>[];
  id?: string;
  patch?: Record<string, unknown>;
  value?: unknown;
  summary?: string;
  idempotencyKey?: string;
}

/**
 * Why a message couldn't go to the project's AI: it isn't connected ('off'), it's out of plan usage ('limit'),
 * or the turn failed ('error'). resetAt is when the limit ends, when the AI said so.
 */
export interface AgentBlock {
  agent: AgentId;
  /** signin: its sign-in expired or its key was refused; the card offers Sign in, then Try again (never sends by itself). */
  why: 'off' | 'limit' | 'error' | 'signin';
  resetAt?: number;
  /** For why 'error': plain-language error message shown in the recovery card. */
  error?: string;
  /** For why 'error': the AI's program is too old. It sends by itself once that is updated (updates.ts). */
  update?: boolean;
  /** Requests tasks passed on that wait with it (Project.heldHandoffs), so the card can say so. */
  requests?: { taskId: string; title: string }[];
}

/** Live health of a running turn across all engines: active, retrying a transient error, slow (45s+), or stalled (3m+). */
export interface RunHealth {
  phase: 'active' | 'retrying' | 'slow' | 'stalled';
  /** Epoch ms when this turn started or entered this phase. */
  since: number;
  /** Epoch ms of the last event received from the provider. */
  lastEventAt?: number;
  /** Current retry attempt (1-based) and total max attempts when phase === 'retrying'. */
  attempt?: number;
  maxAttempts?: number;
  /** Epoch ms when the next retry attempt fires. */
  retryAt?: number;
  /** Short plain reason, e.g. "Claude is overloaded". */
  reason?: string;
  /** Stalled for so long (10 minutes) that you get a notification: nothing may be coming any more. */
  long?: boolean;
}

/** A file attached to a chat message. Kept in the app's data folder, per project. */
export interface Attachment {
  id: string;
  name: string;
  size: number;
  mime: string;
}

/**
 * One phase of a turn, like "Checking how the current workflow works". The agent names
 * phases with set_plan; without a plan the app groups tool steps by kind (auto).
 */
export interface RunPhase {
  title: string;
  state: 'done' | 'live' | 'todo';
  /** Tool steps, like "Read engine.ts". Compacted to [] on older finished runs (stepCount keeps the total). */
  steps: string[];
  /** Preserved count of steps after older finished runs are compacted. */
  stepCount?: number;
  /** Claude's summarized thinking during this phase. */
  thinking?: string;
  /** True for groups the app made because the agent set no plan. */
  auto?: boolean;
  startedAt?: number;
  endedAt?: number;
}

export interface Run {
  phases: RunPhase[];
  live: boolean;
  startedAt: number;
  endedAt?: number;
  /**
   * Set when the turn did not finish on its own: closed (the app quit or crashed mid-turn),
   * stopped (you pressed Stop), failed (it ended with an error). The fold then reads "Stopped after …".
   */
  cut?: 'closed' | 'stopped' | 'failed';
  /** Tokens this turn used, when its agent program reports them (Claude Code does). */
  tokens?: TokenUse;
}

/**
 * Tokens used, by kind, as the agent program reported them. The kinds are priced very differently (a cached token
 * costs a fraction of a fresh one to read), so `cost` is the fairer single number: what the same calls cost at API
 * prices, by Claude Code's own estimate. Not what your plan charges. See docs/token-usage.md.
 */
export interface TokenUse {
  /** Input that was not cached. */
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  cost?: number;
}

/** A session's totals after its latest turn, kept so the next turn's own use can be worked out (server/token-use.ts). */
export interface SessionTokens extends TokenUse {
  sessionId: string;
}

/** Hybrid auto-merge state on an open pull request: GitHub native ('host') or Surfers watcher fallback ('app'). */
export interface PrAutoMerge {
  mode: 'host' | 'app';
  method: 'squash' | 'merge' | 'rebase';
  /** The commit SHA armed for app-side auto-merge, so an unexpected push won't merge unreviewed commits. */
  headSha?: string;
  armedAt: number;
  /** Set when app-side auto-merge paused due to a failed check, conflicts, new commits, or a merge error. */
  paused?: string;
}

/** Most autofix tries a pull request gets in a row; the count starts over when its checks pass or you press Fix checks. */
export const AUTOFIX_TRIES = 3;

/**
 * Autofix: a check failed on a pull request a task opened, and the task's agent was sent its logs to fix it and push.
 * fixing: a turn is on it (or queued). pushed: it pushed a fix and checks run again. stopped: it gave up (why says
 * why): too many tries, or the agent found nothing to fix in the code (a flaky test, a missing secret).
 */
export interface PrAutofix {
  state: 'fixing' | 'pushed' | 'stopped';
  /** Tries so far in this run, up to AUTOFIX_TRIES. */
  tries: number;
  /** The failing commit the last try was for: one try per commit, never two. */
  sha?: string;
  /** The checks that failed, by name. */
  failed?: string[];
  why?: string;
  at: number;
}

/** Linked Surfers GitHub App installation on the Relay for instant E2E-sealed PR webhooks. */
export interface GitHubAppInstallation {
  installationId: string;
  accountLogin?: string;
  /** '*' when installed on all repositories, or an array of lowercase 'owner/repo' strings. */
  repos: '*' | string[];
  updatedAt: number;
}

/** GET /api/github/app */
export interface GitHubAppStatus {
  relaySignedIn: boolean;
  relayConnected: boolean;
  configured: boolean;
  slug?: string;
  installations: GitHubAppInstallation[];
}

export interface PullRequest {
  id: string;
  projectId: string;
  /** The task that opened it, or found it first. */
  taskId: string;
  /** Other tasks that pushed to its branch, so it counts as theirs too (one pull request, several tasks). */
  alsoTasks?: string[];
  folderName: string;
  host: Host;
  number?: number;
  url: string;
  title: string;
  state: 'open' | 'merged' | 'closed' | 'untracked';
  checks: 'pass' | 'fail' | 'pending' | 'none';
  headSha?: string;
  /** The branch it merges from and into, as the host has them. */
  branch?: string;
  base?: string;
  draft?: boolean;
  /** Whether it can merge, from GitHub's mergeable_state. Not set for Bitbucket, or once it isn't open. */
  mergeable?: 'clean' | 'conflicts' | 'blocked' | 'unknown';
  /** Armed to merge automatically once all checks pass and the pull request is clean. */
  autoMerge?: PrAutoMerge;
  /** Where autofix stands on it, while a run is on or just stopped. */
  autofix?: PrAutofix;
  /** You turned autofix off for this pull request (its ⋯ menu), whatever Settings says. */
  autofixOff?: boolean;
  updatedAt: number;
  /** The app is asking the host about it right now: its card shows a spinner and "Checking…". */
  checking?: boolean;
}

export interface Note {
  id: string;
  /** The project it belongs to, or SHARED_MEMORY for a note in a file of the shared library. */
  projectId: string;
  /** The memory file it sits in. Missing: an older note not sorted into a file yet, loaded in full like before. */
  fileId?: string;
  text: string;
  source: string;
  /** Every note is kept now. 'new' (waiting for Keep) is only in state saved before task notes were kept by themselves. */
  status: 'new' | 'kept';
  at: number;
  /** An agent saved or changed it and you haven't opened Memory since: shows New there. */
  unseen?: boolean;
  /** The words an agent replaced, shown struck through for a day (WAS_FOR) so you can see what changed. */
  was?: string;
  changedAt?: number;
  /** You said it, wrote it or put it back: only something newer from you replaces or removes it (server/memory.ts, isYours). */
  yours?: boolean;
}

/** How long Memory shows a note's old words after an agent changed it. */
export const WAS_FOR = 24 * 60 * 60_000;

/** A note saved, changed or removed. Never shown in a chat (since 2026-12-31): Memory lists them under Recent changes. */
export interface MemoryChange {
  kind: 'saved' | 'updated' | 'removed';
  noteId: string;
  /** The note's words after the change (for 'removed': the words it had). */
  text: string;
  /** The memory file it went into, like "design/rules.md". Missing for notes not in a file. */
  path?: string;
  /** For a file in the shared library. */
  shared?: boolean;
  /** The agent made the file for this note. Undo removes the file too, when nothing else is in it. */
  newFile?: string;
  /** For 'updated': the words before. */
  was?: string;
  /** For 'updated': the whole note before, so Undo puts it back in its place too. Missing in changes from before 2026-12-31. */
  before?: Note;
  /** For 'removed': the whole note, so Undo can put it back as it was. */
  removed?: Note;
  /** You pressed Undo. */
  undone?: boolean;
}

/** One line of Memory's Recent changes, kept in memory-changes.json next to the state (server/memory-log.ts). */
export interface MemoryEntry extends MemoryChange {
  id: string;
  /** The crew member whose chat or task did it, or SHARED_MEMORY when you deleted a shared note. */
  projectId: string;
  taskId?: string;
  /** Who did it, in words: "From Fix login, 3 Dec", or "You". */
  from: string;
  at: number;
}

/** A recent change as the Mac and the phone list it (GET /api/projects/:id/memory/changes). */
export interface MemoryChangeView extends Omit<MemoryEntry, 'before' | 'removed' | 'newFile'> {
  /** Undo would work: it wasn't undone, and the note hasn't changed again since. */
  canUndo: boolean;
  /** The note is still there with these words, so it can be corrected. */
  canEdit: boolean;
}

/** The projectId of files and notes in the library every project shares. */
export const SHARED_MEMORY = 'shared';

/**
 * One file in a memory library: a title, a one-line summary and its notes (Notes with this fileId).
 * Sessions see every file's path and summary in an index and open the ones they need; nobody sets
 * when a file loads. Two libraries: each project's own (projectId) and one every project shares
 * (projectId SHARED_MEMORY). A project file wins over a shared file with the same path.
 */
export interface MemoryFile {
  id: string;
  /** The project it belongs to, or SHARED_MEMORY. */
  projectId: string;
  /** Folders and a name, lower case, ending in .md: "design/rules.md". */
  path: string;
  title: string;
  summary: string;
  /** An agent saved into it and you haven't opened it since: New in Memory. */
  unseen?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** A memory file as the Memory screen and the phone list it (GET /api/projects/:id/memory). */
export interface MemoryFileView extends MemoryFile {
  shared: boolean;
  /** How many notes it holds. */
  notes: number;
  /** A shared file this project has its own file for, at the same path: sessions here get the project's. */
  replaced?: boolean;
}

/** One project's memory: its own library, the shared one, and older notes not in a file yet. */
export interface MemoryTree {
  project: MemoryFileView[];
  shared: MemoryFileView[];
  /** Older notes not sorted into a file yet. Sessions get these in full, as before the library. */
  unsorted: Note[];
  sort?: MemorySort;
}

/** "Sort into files": an agent's grouping of the older notes, waiting for the owner to accept or change it. */
export interface MemorySort {
  state: 'working' | 'ready' | 'failed';
  error?: string;
  files: SortedFile[];
  at: number;
}

export interface SortedFile {
  shared: boolean;
  path: string;
  title: string;
  summary: string;
  /** Ids of the older notes that go into it. */
  noteIds: string[];
}

/**
 * A reply being written, sent to open Mac windows as a passing event ("live {json}" on /api/events), never stored
 * and never sent through the relay (M06, server/live-text.ts). key: 'lead:<project id>', 'task:<task id>' or
 * 'thread:<thread id>'. text: the block so far. replacedBy: the block ended and was saved as this message.
 * clear: a tool call started or the block was dropped. end: the turn ended.
 */
export interface LiveText {
  key: string;
  turn: string;
  text: string;
  replacedBy?: string;
  clear?: boolean;
  end?: boolean;
  /**
   * The page the turn is writing for show_artifact, apart from its words: its card waits in the chat behind frost.
   * url: where the page is drawn as it is written (frame-server.ts), only on the computer that writes it. null: it is
   * written, or dropped.
   */
  page?: { title: string; url?: string } | null;
}

/** Persistent background daemon state (Mac app). Used for drain-then-swap updates without stopping running agents. */
export interface DaemonState {
  /** Content hash of the running server+UI build (from build.json). */
  buildId?: string;
  /** True when running detached from the Mac window as a persistent background daemon. */
  persistent?: boolean;
  /** Set when a newer build is staged and waiting for active turns/jobs to finish before swapping. */
  pendingUpdate?: {
    buildId: string;
    version?: string;
    stagedAt: number;
    activeCount: number;
  };
  /** True briefly while the daemon is handing off to the newly staged build. */
  swapping?: boolean;
}

export interface Snapshot {
  projects: Project[];
  tasks: Task[];
  messages: Message[];
  prs: PullRequest[];
  /**
   * Pull requests you untracked (POST /api/prs/:id/untrack), so the app doesn't pick them up again:
   * "<projectId>:<folderName>#<number>" and "<projectId>:<folderName>@<branch>". Opening a pull request again clears its branch.
   */
  prIgnore?: string[];
  notes: Note[];
  /** Memory files of every project and of the shared library. Missing in state saved before the library. */
  memoryFiles?: MemoryFile[];
  /** Reusable SKILL.md playbooks per crew and shared across all crew. */
  skills?: Skill[];
  /** The MCP server library from Settings. Secret values live in the Keychain, never here. */
  mcpServers?: McpServer[];
  /** App-wide choices from Settings. Missing in state saved before there were any. */
  settings?: AppSettings;
  /** One-time changes to saved data already made, like 'commands-all'. */
  migrated?: string[];
  /** Workflows from Settings. Missing in state saved before they existed. */
  workflows?: Workflow[];
  /** Plan limits per AI, as its own program last reported them (Claude Code, Codex). Only AIs on a plan that reports them. */
  usage?: Partial<Record<AgentId, PlanUsage>>;
  /** The AI tools' updates (updates.ts), for Settings, About. */
  updates?: UpdatesState;
  /** The update card above your name and on the iPhone's Home, words and all (shared/updates.ts). Missing: nothing to say. */
  updateCard?: UpdateCard;
  /** Updates of the Mac app itself (app-update.ts): the update card and Settings, About read it. */
  appUpdate?: AppUpdateState;
  /** Persistent daemon build & pending drain-swap status (Mac app). */
  daemon?: DaemonState;
  /** Prompts waiting to be sent (queued behind a live turn, paused after Stop/restart, scheduled, or waiting on another task). */
  queued?: QueuedPrompt[];
  /** App-managed background jobs started by tasks (survive across turns and report back on exit). */
  jobs?: BackgroundJob[];
  /** Recurring routines across all bots and projects. */
  routines?: Routine[];
  /** Global safeguards for routines (Settings > Routines). */
  routineSettings?: RoutineSettings;
  /** Group chats and their threads. Missing in state saved before groups. */
  groups?: Group[];
  threads?: Thread[];
  /**
   * The sidebar's one list of bots and groups, mixed, in your own order (bot and group ids, from your last drag).
   * Show it with `sideIds` (order.ts): anything not in it yet goes on top. Missing until you first reorder.
   */
  sideOrder?: string[];
}

// ---------- routines ----------

export type RoutineScheduleKind = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'interval';

/** Human-first schedule evaluated in an IANA timezone (defaults to the Mac's local timezone). */
export interface RoutineSchedule {
  kind: RoutineScheduleKind;
  /** 0..23, required for daily, weekdays, weekly, monthly. */
  hour?: number;
  /** 0..59, defaults to 0. */
  minute?: number;
  /** 0=Sun .. 6=Sat, required for weekly. */
  daysOfWeek?: number[];
  /** 1..31, required for monthly (clamped to the last day of shorter months). */
  dayOfMonth?: number;
  /** For interval: repeat every N minutes (min 15, max 10080). */
  everyMinutes?: number;
  /** IANA timezone name, e.g. 'Asia/Singapore'. Missing means the Mac's current timezone. */
  timezone?: string;
}

export type RoutineNotifyMode = 'changes' | 'always' | 'needs_only';
export type RoutineMissedPolicy = 'catch_up' | 'skip';
export type RoutineRunOutcome = 'running' | 'done' | 'ready' | 'quiet' | 'failed' | 'skipped_overlap' | 'skipped_missed' | 'skipped_limit';

export interface RoutineRunRecord {
  id: string;
  taskId?: string;
  scheduledFor: number;
  startedAt: number;
  endedAt?: number;
  outcome: RoutineRunOutcome;
  summary?: string;
  error?: string;
  lateByMs?: number;
}

export type RoutineGithubEvent = 'ci_failed' | 'review_requested' | 'changes_requested' | 'pr_ready';
export type RoutineTrigger =
  | { kind: 'schedule' }
  | { kind: 'github'; event: RoutineGithubEvent; repo?: string }
  | { kind: 'webhook'; token: string };

export interface Routine {
  id: string;
  projectId: string;
  name: string;
  /** What the routine does each run, passed as the task's brief. */
  prompt: string;
  schedule: RoutineSchedule;
  /** Optional trigger: missing means time-based schedule; 'github' listens to PR/CI changes; 'webhook' listens via Relay hook URL. */
  trigger?: RoutineTrigger;
  enabled: boolean;
  /** When to notify the owner: 'changes' (default, respects finish quiet:true), 'always', or 'needs_only'. */
  notify: RoutineNotifyMode;
  /** What to do if the Mac was asleep/closed past nextRunAt. */
  missedPolicy: RoutineMissedPolicy;
  /** If true, forces read-only ('safe') command mode for runs of this routine. */
  readOnly?: boolean;
  /** Epoch ms of the next scheduled run. */
  nextRunAt: number;
  /** If deferred because the AI hit its plan limit, epoch ms when it will retry. */
  deferredUntil?: number;
  /** Most recent spawned task id (for overlap guard and quick open). */
  lastTaskId?: string;
  lastRunAt?: number;
  /** Consecutive failed runs; auto-pauses at 3. */
  consecutiveFailures?: number;
  /** Plain-language reason when the app paused this routine automatically. */
  pausedReason?: string;
  /** Last 20 run records, newest first. */
  runs: RoutineRunRecord[];
  createdAt: number;
  updatedAt: number;
}

export interface RoutineSettings {
  /** Skip scheduled routine runs when the AI's plan usage is at/above 90% (warnUntil). */
  skipAbove90?: boolean;
}

export interface RoutineCardInfo {
  routineId: string;
  action: 'created' | 'updated' | 'paused' | 'resumed';
}

export interface BackgroundJob {
  id: string;
  projectId: string;
  /** Empty for a crew member's own chat. */
  taskId: string;
  label: string;
  command: string;
  cwd: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  exitCode?: number | null;
  startedAt: number;
  endedAt?: number;
  /** Last ~40 lines of combined stdout/stderr, updated live while running. */
  tail?: string;
  /** Full log file inside the task's scratch folder. */
  logPath?: string;
  /** When it last printed anything (its start, before the first line). The pill says "quiet 12m" from 10 minutes on. */
  lastOutputAt?: number;
  /** How long it may run before its task is asked whether it should go on, in minutes (run_background max_minutes). */
  maxMinutes?: number;
  /** The agent ran it inside its turn, and it moved aside when you wrote. It belongs to the AI's program. */
  moved?: true;
  /** Its AI can't stop one command by itself, only the whole turn. */
  noStop?: true;
  /** Who stopped it, once stopped. */
  stoppedBy?: 'you' | 'agent';
  /** When the task was woken about it: quiet for a long time, or past its limit. Once each. */
  quietToldAt?: number;
  lateToldAt?: number;
}

/** Compares two versions like 2.1.327. Positive when a is newer. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** One plan limit window: how much is used, 0 to 100, and when it resets (ms). */
export interface PlanWindow {
  pct: number;
  resetsAt?: number;
}

/**
 * An AI's plan limits, from its own program (Claude Code's /usage data and rate limit events, Codex's
 * account/rateLimits). The app never reads a sign-in. Times are ms; a warning or limit is over once its time has passed.
 */
export interface PlanUsage {
  /** The short window: Claude's 5-hour session, ChatGPT's primary window. */
  session?: PlanWindow;
  /** The week, all models. */
  week?: PlanWindow;
  /** Per-model or per-group limits, such as Opus weekly or Antigravity's Claude & GPT / Argon pools. */
  models?: (PlanWindow & { name: string; window?: 'session' | 'week' })[];
  /** The AI warned you're close to a limit, until this time. */
  warnUntil?: number;
  /** A limit on the whole AI is reached until this time. Work on any of its models waits and starts again then. */
  limitedUntil?: number;
  /** Limits reached on one model group only (Gemini, Claude & GPT, Opus). Other models on the AI still run; these only warn. */
  limits?: { name: string; until: number }[];
  /** When the numbers were last reported. */
  checkedAt?: number;
  /** Pay-per-use credit in US dollars (OpenRouter): used so far, the key's limit and what's left of it, and today. */
  credit?: { used: number; limit?: number; left?: number; today?: number };
}

/** A window that has reset since it was last reported counts as unused. */
export function livePct(w: PlanWindow | undefined, now = Date.now()): number {
  if (!w) return 0;
  return w.resetsAt && w.resetsAt <= now ? 0 : w.pct;
}

/** The fuller of the windows, the one the ring beside Send shows. */
export function fullestWindow(u: PlanUsage | undefined, now = Date.now()): PlanWindow | undefined {
  const all = [u?.session, u?.week, ...(u?.models || [])].filter((w): w is PlanWindow => !!w);
  return all.sort((a, b) => livePct(b, now) - livePct(a, now))[0];
}

/** Limited, warned (by the AI itself) or fine, right now. */
export function usageState(u: PlanUsage | undefined, now = Date.now()): 'limited' | 'warning' | 'ok' {
  if (u?.limitedUntil && u.limitedUntil > now) return 'limited';
  if (u?.warnUntil && u.warnUntil > now) return 'warning';
  return 'ok';
}

/** Words in a quota group's name that tell which models it covers: "Claude & GPT" is claude, gpt. */
const groupWords = (name: string) => name.toLowerCase().split(/[^a-z0-9.]+/).filter((w) => w.length > 1 && !['and', 'models', 'model'].includes(w));

/** Whether a quota group (by its name) covers a model, judged by the model's id and label. Without a model, it doesn't. */
export function groupCovers(group: string, model: { id?: string; label?: string } | string | undefined): boolean {
  if (!model) return false;
  const text = (typeof model === 'string' ? model : `${model.id || ''} ${model.label || ''}`).toLowerCase();
  const words = groupWords(group);
  return words.length > 0 && words.some((w) => text.includes(w));
}

/** Group limits still on now: the ones that cover this model, or all of them without a model. */
export function activeLimits(u: PlanUsage | undefined, model?: { id?: string; label?: string } | string, now = Date.now()): { name: string; until: number }[] {
  return (u?.limits || []).filter((l) => l.until > now && (model === undefined || groupCovers(l.name, model)));
}

/** "Gemini models out until 10:26 PM, may fail": the AI's own reached limits, as a heads-up (never a refusal). */
export function limitWarning(u: PlanUsage | undefined, now = Date.now()): string | undefined {
  const l = activeLimits(u, undefined, now);
  if (!l.length) return undefined;
  const until = Math.max(...l.map((x) => x.until));
  const names = l.map((x) => x.name.replace(/\s+models?$/i, '')).join(' and ');
  return `${names} models out until ${resetLabel(until, now)}, may fail`;
}

/** "4:10 PM" today or within the next hours, "Mon 9:00 AM" later in the week. */
export function resetLabel(at: number, now = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === new Date(now).toDateString() || at - now < 18 * 3600_000) return time;
  if (at - now < 6 * 24 * 3600_000) return d.toLocaleDateString([], { weekday: 'short' }) + ' ' + time;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** "2h 10m", "25m": time left until a reset. */
export function leftLabel(at: number, now = Date.now()): string {
  const m = Math.max(1, Math.round((at - now) / 60_000));
  return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '');
}

/** How Claude is paid for: your Claude API key, or your own Claude Code sign-in (Pro or Max plan). */
export type ClaudeVia = 'api-key' | 'claude-code';

export interface AppSettings {
  claudeVia?: ClaudeVia;
  /** The agent new projects and bots start with. Missing means Claude. */
  defaultAgent?: AgentId;
  /** One-time tips you've seen, like 'first-task' or 'first-ask'. Shared with the phone. */
  tipsSeen?: string[];
  /** Linked pull requests found to be merged (PrRef.key), newest last, so their links are purple from the start. */
  mergedPrs?: string[];
  /** The workflow new projects and bots start with. Missing means none. */
  defaultWorkflow?: string;
  /** Auto-start OrbStack or Docker Desktop when a crew needs its sandbox computer. Default true. */
  autoStartDocker?: boolean;
  /** How the Mac app updates itself (app-update.ts). Missing means 'download'. */
  appUpdates?: AppUpdateMode;
  /** Update the AI tools by themselves when nothing runs on them (updates.ts). Missing means on. */
  toolUpdates?: boolean;
  /** Experimental: My browser, a Chrome on this Mac with your sign-ins that crew can use (mac-browser.ts). */
  myBrowser?: boolean;
  /** Which browser My browser uses, by bundle id ("com.brave.Browser"). Missing means the first one found. */
  myBrowserApp?: string;
  /**
   * My browser on Ego Lite: crew drive your everyday Ego Lite (its own sign-ins) with Ego's ego-browser CLI instead of
   * Surfers' computer_ tools. Only counts while Ego Lite is the picked browser.
   */
  myBrowserEgoTools?: boolean;
  /** First-run setup: the one screen and the sidebar's ring (shared/setup.ts). */
  setup?: SetupState;
  /** Which things notify, on this computer and the phone. A missing one is on. */
  notify?: NotifyPrefs;
  /** Fix failing CI automatically on pull requests crew opened (autofix). Missing means on. */
  prAutofix?: boolean;
  /** The weekly clean-up of memory. Missing: on. */
  memoryTidy?: boolean;
  /** Keep this computer awake while plugged in so remote devices (work PC, iPhone) can always reach it. */
  keepAwake?: boolean;
  /** Your own API's endpoints (keys in the Keychain). */
  apiEndpoints?: ApiEndpoint[];
  /** OpenCode is connected on its free models (no OpenCode Console key needed). */
  opencodeFree?: boolean;
}

/** needs: a question or permission is waiting on you. ready: a task finished and is Ready. done: a reply, merged work or a routine's result. */
export interface NotifyPrefs {
  needs?: boolean;
  ready?: boolean;
  done?: boolean;
}

/**
 * How Surfers updates itself. auto: downloads and installs when you quit, then says "Updated" once.
 * ask: the update card when one is out, nothing downloads until you press Update.
 * download: downloads in the background, then the update card offers Restart now (or it installs when you quit).
 */
export type AppUpdateMode = 'auto' | 'ask' | 'download';

export const APP_UPDATE_MODES: { id: AppUpdateMode; label: string; line: string }[] = [
  { id: 'auto', label: 'Automatically', line: 'Downloads updates and installs them when you quit. You’ll see “Updated” once.' },
  { id: 'ask', label: 'Ask first', line: 'A card above your name when an update is out. Nothing downloads until you say.' },
  { id: 'download', label: 'Download, then ask', line: 'Downloads updates in the background, then asks you to restart.' },
];

/**
 * The update setting in use. Windows can't install while you quit (its installer opens the app again), so Auto
 * isn't offered there and a saved Auto counts as Download first: it downloads, then asks you to restart.
 */
export function appUpdateMode(s: AppSettings | undefined, win = false): AppUpdateMode {
  const mode = s?.appUpdates === 'auto' || s?.appUpdates === 'ask' ? s.appUpdates : 'download';
  return win && mode === 'auto' ? 'download' : mode;
}

/** The Mac app's own updates, as the shell last reported them (app-update.ts). */
export interface AppUpdateState {
  /** The Mac app runs, so it can update. False in the browser version. */
  shell?: boolean;
  /** The version running now. */
  current?: string;
  /** What the last check or download said. */
  state?: 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';
  /** The newer version, when there is one. */
  version?: string;
  /** Its release notes. */
  notes?: string;
  /** Download progress, 0 to 1. */
  progress?: number;
  error?: string;
  checkedAt?: number;
  /** You pressed Update or Restart now (or Check now): errors and progress show on the card. */
  asked?: boolean;
  /**
   * Restart now was pressed where restarting stops the work going on (Windows). ask: nothing chosen yet; wait: it
   * restarts when the work is done. jobs: how much there is.
   */
  hold?: 'ask' | 'wait';
  jobs?: number;
  /** The version Later was pressed on: no card for it. */
  dismissed?: string;
  /** The version that ran last time, to notice an update happened. */
  lastRun?: string;
  /** This launch is a newer version than the last one: says "Updated" once. */
  updated?: { from: string; to: string; seen?: boolean };
}

/**
 * One main agent as Settings shows it. tone: ok green (ready), need yellow (you have to act), work blue (busy).
 * The app never sees a plan sign-in: each agent program keeps its own.
 */
/** Who an AI's own program says is signed in (shared/ai-account.ts). Only what it reports: Grok Build names no team. */
export interface AgentAccount {
  email?: string;
  /** The organization (Claude) or workspace (ChatGPT). 'Personal' for a Claude organization of your own. */
  org?: string;
  /** "Max plan" */
  plan?: string;
}

export interface AgentView {
  id: AgentId;
  /** The program is on this Mac (Codex can be downloaded by the app; Grok and Gemini you install). */
  installed: boolean;
  version?: string;
  /** Signed in with a plan through the agent's own program. */
  plan: boolean;
  /** An API key for this agent is saved in the Keychain. */
  key: boolean;
  /** Runs can start. */
  ready: boolean;
  /** One plain line for the row. */
  line: string;
  tone: 'ok' | 'need' | 'work' | '';
  /** Ways to connect this agent offers. Gemini has no plan sign-in: Google ended it for Gemini CLI (Antigravity has one). */
  canPlan: boolean;
  canKey: boolean;
  /** A sign-in or install is running in Terminal or the browser. */
  waiting?: 'sign-in' | 'install';
  /** A download the app runs failed: the row offers Try again. */
  retry?: boolean;
  /** The program is on disk but couldn't start (e.g. ENOEXEC after a broken update): offer Try again and Reinstall. */
  broken?: boolean;
  /** The app is installing or upgrading the agent's program (Claude Code, Grok Build, Gemini CLI), or it failed. */
  setup?: { state: 'installing' | 'failed'; kind?: 'install' | 'upgrade'; progress?: number; error?: string; since?: number; note?: string };
  /** A 1-click CLI upgrade is available (e.g. legacy v1 Grok CLI -> Unified Grok Build 2.0). */
  upgrade?: { label: string; note?: string };
  /**
   * While waiting is 'install', whichever way the program arrives (the app's own download, or the maker's installer):
   * percent when the size is known (0 to 99), when it started (ms), and the installer's latest line when it says one.
   */
  progress?: InstallProgress;
  /** Why the last plan sign-in didn't work (ChatGPT: Codex couldn't download or start, or the sign-in failed). */
  error?: string;
  /** The models your sign-in can use, as the AI's own program last said. Empty until it has answered. */
  models: AgentModel[];
  /**
   * 'agent' once its program has answered; 'known' while Claude Code hasn't (the models it's known to list, so the
   * menu has names); 'none' before that (connected: checking; not connected: nothing to show).
   */
  modelsFrom: 'agent' | 'known' | 'none';
  /** Asking its program for the list right now. */
  modelsChecking?: boolean;
  /** Why its program couldn't be asked for the list, until an ask works. */
  modelsError?: string;
  /**
   * Its sign-in stopped working (expired, revoked, or signed out outside the app), or the AI refused its API key:
   * 'plan' or 'key'. Kept until you sign in again (or change the key) or a turn on it works. The chat, the model
   * picker and Settings offer Sign in right there.
   */
  expired?: 'plan' | 'key';
  /** On a plan: the account and organization it's signed in with, when its program says. Antigravity CLI doesn't. */
  account?: AgentAccount;
  /** Your own API: the endpoints you added. */
  endpoints?: ApiEndpointView[];
}

export interface AgentsView {
  default: AgentId;
  agents: AgentView[];
}

/** Your installed Claude Code, as Settings shows it. The app never sees its sign-in token. */
export interface ClaudeCodeView {
  /** Where `claude` was found, or nothing when it isn't installed. */
  path?: string;
  version?: string;
  signedIn: boolean;
  /** Who is signed in, and in which organization. */
  account?: AgentAccount;
  /** The app has its own downloaded copy, for Claude on an API key. */
  appCopy?: boolean;
  /** The `claude` file exists on disk but couldn't be executed (e.g. ENOEXEC). */
  broken?: boolean;
  /** Why the check failed, in plain words, when it did. */
  error?: string;
}

/** How your Claude Code was installed, which decides how it is updated. */
export type ClaudeInstall = 'native' | 'npm' | 'homebrew' | 'unknown';

/** Whether a newer Claude Code is out, from Settings. */
export interface ClaudeCodeUpdateView {
  current?: string;
  /** Newest version on your release channel, or nothing when the check failed. */
  latest?: string;
  channel: 'latest' | 'stable';
  install: ClaudeInstall;
  available: boolean;
  /** Anthropic's newest version, when it's newer than the one your channel or Homebrew has. */
  newest?: string;
  /** The app can run the update itself (Anthropic's installer, npm or Homebrew). */
  canUpdate: boolean;
  /** Why the check failed, in plain words, when it did. */
  error?: string;
}

/** Who in a project can call a server's tools: the lead and its tasks, only tasks, or only the lead. */
export type McpUseBy = 'all' | 'tasks' | 'lead';
/** What happens when an agent calls a tool: runs, asks you first, or is refused. */
export type McpToolRule = 'allow' | 'ask' | 'block';
export type McpStatus = 'unknown' | 'checking' | 'connected' | 'failed' | 'needs-auth';

/**
 * What agents may do with one account: everything its tool rules allow, changes only after your OK, or nothing but
 * reading. Goes by the tools the app itself marks as only reading; one it doesn't mark counts as a change.
 */
export type McpLimit = 'all' | 'ask' | 'read';

export interface McpTool {
  name: string;
  description: string;
  /** The app says this tool changes nothing. */
  readOnly?: boolean;
}

export interface McpServer {
  id: string;
  name: string;
  /** Short name agents see in tool names: mcp__<key>__<tool>. Unique, letters, digits, - and _. */
  key: string;
  kind: 'remote' | 'local';
  /** Remote: where it lives, and how to talk to it. */
  url?: string;
  transport?: 'http' | 'sse';
  /** Local: the program to start and its arguments. */
  command?: string;
  args?: string[];
  /** Names of the secrets it needs: HTTP headers for remote servers, environment variables for local ones. Values are in the Keychain. */
  secrets: string[];
  useBy: McpUseBy;
  /** Switched on when a project or bot is made. */
  onByDefault: boolean;
  /** The rule for tools without their own rule, including ones the server adds later. */
  newTools: McpToolRule;
  rules: Record<string, McpToolRule>;
  /** What the last check found. */
  tools: McpTool[];
  status: McpStatus;
  error?: string;
  checkedAt?: number;
  createdAt: number;
  /** Remote servers you sign in to instead of pasting a token: OAuth in your browser, or your GitHub account from Accounts. */
  auth?: 'oauth' | 'github';
  /** Which gallery entry it came from, if any. */
  catalogId?: string;
  /** Which of its app's accounts it is ("Prod"), once the app has more than one. `name` is then "Grafana Prod" and `app` "Grafana". */
  account?: string;
  app?: string;
  /** Shared by the accounts of a server you added yourself. Gallery apps go by catalogId. */
  group?: string;
  /** What agents may do with it. Missing: everything its tool rules allow. */
  limit?: McpLimit;
  /** Local servers with an address of their own (Grafana): the host, to tell accounts apart. */
  address?: string;
  /** A browser sign-in in progress, or how the last one ended. Not saved across launches. */
  signIn?: McpSignIn;
}

/** MCP servers found in your other AI tools' config files, for the import sheet. Never carries secret values. */
export interface FoundMcpView {
  tools: {
    tool: 'claude-code' | 'codex' | 'grok' | 'gemini';
    label: string;
    /** Where it was read from, with your home folder as ~. */
    file: string;
    servers: { name: string; kind: 'local' | 'remote'; line: string; secrets: string[]; have: boolean }[];
  }[];
  /** Servers not in Settings yet. */
  count: number;
}

export type McpSignIn = { state: 'waiting'; url: string; startedAt: number } | { state: 'error'; error: string };

/** One service in the Add gallery. See server/mcp-catalog.ts. */
export interface McpCatalogEntry {
  id: string;
  name: string;
  /** The company that runs the server. */
  by: string;
  category: 'Dev' | 'Docs' | 'Design' | 'Data' | 'Money' | 'Google' | 'Other';
  blurb: string;
  url: string;
  auth: 'oauth' | 'github' | 'google' | 'later';
  /** Where the browser goes to sign in, shown to you. */
  host: string;
  /** Google: the scopes to ask for, and the APIs to turn on in Google Cloud. */
  scopes?: string[];
  apis?: string[];
  /**
   * Services with one server per region (Datadog): you pick one when you connect. The first is the default,
   * and `url`/`host` above match it.
   */
  sites?: McpCatalogSite[];
  /**
   * Connect with a form instead (Grafana: any Grafana URL and a token, run on this Mac). The sign-in above
   * stays as the other way (Grafana Cloud only).
   */
  form?: 'grafana';
}

export interface McpCatalogSite {
  id: string;
  /** Shown in the menu, like "US1 · app.datadoghq.com". */
  label: string;
  url: string;
  host: string;
}

export interface McpCatalogView {
  entries: McpCatalogEntry[];
  /** Your own Google OAuth client is saved. Google entries sign in with it instead of Surfers' own. */
  googleClient: boolean;
  /** Google entries can sign in with Surfers' own Google client, through the relay (this Mac is signed in to Surfers). */
  googleRelay?: boolean;
  /** The redirect URI to add to your Google client. */
  googleRedirect: string;
  /** You're signed in to GitHub under Accounts. */
  github: boolean;
}

export type GitHubDeviceState =
  | { status: 'idle' }
  | { status: 'waiting'; userCode: string; verificationUri: string; expiresAt: number }
  | { status: 'done'; login: string }
  | { status: 'error'; error: string };

/** chatgpt: OpenAI's Codex, signed in with your ChatGPT plan. key: an OpenAI API key, billed per image. */
export type ImageBackend = 'chatgpt' | 'key';

/** OpenAI under Settings, Accounts: what makes images, and the state of Codex and its sign-in. */
export interface OpenAIView {
  /** What make_image uses now. ChatGPT wins when both are set. */
  via: ImageBackend | 'none';
  chatgpt: boolean;
  key: boolean;
  /** Codex, the OpenAI app that signs in with ChatGPT. The app downloads its own copy unless you have one. */
  codex: { state: 'missing' | 'installing' | 'ready' | 'failed'; progress?: number; error?: string; since?: number };
  /** A ChatGPT sign-in in progress in your browser, or the last one that failed. */
  signIn?: { status: 'waiting'; url?: string } | { status: 'error'; error: string };
}

/** One image maker in Settings > AI: OpenAI, a model on this Mac, or your own server. */
export interface ImageMakerView {
  /** 'openai', 'local:<model id>' or 'server:<id>'. */
  id: string;
  name: string;
  kind: 'online' | 'local' | 'server';
  /** Can make an image now. */
  ready: boolean;
  /** One line under the name: how it's set up, or what's missing. */
  detail: string;
}

/** A file a model needs, pinned by size and SHA-256. The URLs are tried in order. */
export interface ModelFile {
  path: string;
  bytes: number;
  sha256: string;
  urls: string[];
}

/** One size of a model you can install, such as 8-bit or full quality. */
export interface ModelVariant {
  id: string;
  name: string;
  /** What you get, in a few words. */
  detail: string;
  /** Peak memory while making an image, in GB, as the runner's own notes give it. null when they don't say. */
  memoryGB: number | null;
  files: ModelFile[];
  /** Extra arguments for the runner when this size makes an image. */
  args: string[];
}

/** What a model does. Images is the only kind so far; Settings groups models by kind. */
export type ModelKind = 'image';

/** A model in the app's tested list (catalog). */
export interface CatalogModel {
  id: string;
  kind: ModelKind;
  name: string;
  by: string;
  does: string;
  /** Hugging Face repos this entry covers, so a search result can be matched to it. */
  repos: string[];
  page: string;
  licence: { name: string; url: string; summary: string };
  /** The Python package that runs it and the command it installs. Pinned to the version this was written against. */
  runner: {
    name: string;
    packages: string[];
    python: string;
    command: string;
    source: string;
    /** Arguments to make one image. {weights}, {output}, {prompt}, {width}, {height} and {seed} are filled in. */
    args: string[];
    /** Added once per reference image; {path} is filled in. */
    referenceArgs: string[];
  };
  variants: ModelVariant[];
  /** Reference images it can take for edits. 0 means none. */
  maxReferences: number;
}

export type InstallStep = 'tools' | 'runtime' | 'weights' | 'test';

/** A catalog model and where it is on this Mac. */
export interface LocalModelView extends Omit<CatalogModel, 'variants'> {
  variants: (Omit<ModelVariant, 'files' | 'args'> & { bytes: number })[];
  state: 'none' | 'installing' | 'paused' | 'failed' | 'ready';
  variant?: string;
  /** While installing: the step, and bytes for the download. */
  step?: InstallStep;
  done?: number;
  total?: number;
  error?: string;
  /** How long the test image took, in seconds. */
  testSeconds?: number;
  /** Licence accepted, so the install sheet doesn't ask again. */
  accepted?: boolean;
  /** Disk used on this Mac, in bytes. */
  used?: number;
}

/** A model found on Hugging Face, and whether the app can run it. */
export interface HubModel {
  id: string;
  author: string;
  downloads: number;
  likes: number;
  /** The catalog entry that covers this repo, if any. Without one the app has no runner for it. */
  catalog?: string;
}

/** Your own image server: anything that answers OpenAI's images API (POST /v1/images/generations). */
export interface ImageServer {
  id: string;
  name: string;
  url: string;
  model?: string;
}

export interface ImageMakersView {
  /** The maker projects use unless they pick another. */
  default?: string;
  makers: ImageMakerView[];
  local: LocalModelView[];
  servers: ImageServer[];
  mac: { memoryGB: number; freeBytes: number };
  /** Why models can't run on this computer (Windows, for now): shown in place of Browse. */
  localUnsupported?: string;
}

export interface AccountsView {
  /** GitHub is the gh CLI's sign-in. gh: it is installed; set and login: who it is signed in as. */
  github: { set: boolean; login?: string; gh: boolean };
  openai: OpenAIView;
  /** Image makers that can draw now, and the Default, for project settings. */
  imageMakers: { default?: string; makers: ImageMakerView[] };
  bitbucket: { set: boolean; login?: string };
  claude: { set: boolean; via: ClaudeVia };
  canPickFolder: boolean;
  engine: 'sdk' | 'fake';
  /** True when the Mac app started the server, false in a browser. */
  inApp: boolean;
  /** Whether the system lets the app show notifications, once its shell has said: 'denied' means the switches in Settings are on but nothing arrives. */
  systemNotifications?: 'granted' | 'denied' | 'unset';
  /** First-run setup shows on an empty Mac (shared/setup.ts). Off on the fake engine unless SURFERS_SETUP=1, so e2e scripts keep working. */
  setup?: boolean;
  /** Developer mode is in this build (builds from source only). */
  devTools: boolean;
  /** Image making is shown. Hidden for now unless the server runs with SURFERS_IMAGES=1. */
  images: boolean;
}

/** Developer mode settings and what is saved, for Settings. */
export interface DevView {
  recording: boolean;
  /** When recording turns itself off. */
  until?: number;
  keepDays: number;
  runs: number;
  bytes: number;
}

/** One request to the Claude API and its reply, as recorded. Auth headers and saved secrets are taken out. */
export interface RecordedCall {
  at: number;
  ms: number;
  method: string;
  path: string;
  status?: number;
  error?: string;
  reqHeaders: Record<string, string>;
  reqBody: string;
  resHeaders: Record<string, string>;
  /** As sent: server-sent events for a streamed reply, else JSON. */
  resBody: string;
}

export interface ReviewFile {
  path: string;
  added: number;
  removed: number;
}
export interface ReviewRepo {
  folderName: string;
  /** What the diff is against: the open pull request's base if there is one, else the branch the task was made from ("HEAD" if that checkout was detached). */
  baseBranch: string;
  /** Set when baseBranch comes from this pull request. */
  basePr?: number;
  host: Host;
  files: ReviewFile[];
  merged: boolean;
  /** The task's branch in this repo. Missing for a task working straight in your folder. */
  branch?: string;
  /** The task worked straight in your folder: its changes are already there, nothing to merge. */
  inPlace?: boolean;
  /** The task's copy was removed; the files come from its branch. */
  removed?: boolean;
  /** How many commits the base branch got since this task's branch left it, and which of those files this task changed too. */
  behind?: number;
  behindOverlap?: string[];
  /** Your own folder: its branch and how many files you haven't committed. Says what Merge here will do. */
  yourBranch?: string;
  yourChanges?: number;
}
export interface ReviewView {
  taskId: string;
  summary: string;
  repos: ReviewRepo[];
}

/*
 * The PR workspace (Mac: pr-workspace.tsx, iPhone: PRViews.swift). Changes are read straight from the task's copy on
 * this Mac (no fetch, no commit, no host call), so they show at once, and every file's diff follows in one go. What
 * only the host knows (checks, reviews, comments) comes from GET /api/prs/:id/details.
 */

/** One changed file. status: A added, M modified, D deleted, R renamed (from: its old path). */
export interface ChangeFile extends ReviewFile {
  status?: 'A' | 'M' | 'D' | 'R';
  from?: string;
  /** Changes whenever the file's diff may have: a diff loaded for another v is an old one. Missing from the host. */
  v?: string;
  binary?: boolean;
  /** Generated or very long: left out of GET .../diffs, and read when it's opened. */
  big?: boolean;
}

/** A task's changes in one repo, from its copy (or its branch once the copy is gone). */
export interface RepoChanges {
  taskId: string;
  folderName: string;
  /** The task's branch here. Missing for a task working straight in your folder. */
  branch?: string;
  /** What the files are compared with: the pull request's base when it has one, else the branch the task came from. */
  baseBranch: string;
  files: ChangeFile[];
  /** Files changed but not committed yet (they're in files too). */
  uncommitted?: number;
  /** Commits the base got since this branch left it (local refs only), and which of those files this task changed too. */
  behind?: number;
  behindOverlap?: string[];
  merged?: boolean;
  removed?: boolean;
  inPlace?: boolean;
}

/** GET /api/tasks/:id/changes */
export interface TaskChanges {
  taskId: string;
  repos: RepoChanges[];
}

/** One file's unified diff (GET /api/tasks/:id/changes/file, GET /api/prs/:id/file). */
export interface DiffText {
  diff: string;
  binary?: boolean;
  truncated?: boolean;
}

/**
 * Every file's diff in one go (GET /api/prs/:id/diffs, GET /api/tasks/:id/changes/diffs), so going from file to file
 * never waits. Binary and big files are left out, and so is what's past the size limit; those come one at a time.
 */
export interface DiffTexts {
  files: (DiffText & { path: string })[];
}

/** A CI check on a pull request's latest commit. */
export interface PrCheck {
  /** The host's id for it (a GitHub check run, or a status context). */
  id: string;
  name: string;
  /** The app or workflow that runs it, like "GitHub Actions" or "CI". */
  app?: string;
  state: 'queued' | 'running' | 'pass' | 'fail' | 'skipped' | 'neutral';
  startedAt?: number;
  finishedAt?: number;
  /** Its page on the host. */
  url?: string;
  /** What the check itself said (its title or summary), one or two lines. */
  summary?: string;
  /** A GitHub Actions job: its log can be read here and it can be re-run (GET .../log, POST .../rerun). */
  job?: number;
}

/** A review on a pull request. */
export interface PrReview {
  id: string;
  user: string;
  state: 'approved' | 'changes' | 'commented' | 'dismissed';
  at: number;
  body?: string;
  url?: string;
}

/** A comment on a pull request: on a line of a file (path, line), or on the whole of it. */
export interface PrComment {
  id: string;
  user: string;
  body: string;
  at: number;
  path?: string;
  /** The line in the new file (or the old one for a removed line, with side 'old'). */
  line?: number;
  side?: 'old' | 'new';
  url?: string;
  /** The line it was on has changed since. */
  outdated?: boolean;
}

/** GET /api/prs/:id/details: what the host knows about a pull request beyond Snapshot.prs. */
export interface PrDetails {
  prId: string;
  body?: string;
  author?: string;
  createdAt?: number;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  commits?: number;
  /** Commits its base got since it branched, as the host compares them. */
  behindBy?: number;
  checks: PrCheck[];
  reviews: PrReview[];
  comments: PrComment[];
  /** When the app asked the host. */
  at: number;
  /** Why the host couldn't be asked (no gh sign-in, rate limited); the rest is empty then. */
  error?: string;
}

/** A pull request's changed file as the host has it, for one with no copy on this Mac (GET /api/prs/:id/files). */
export interface HostFile extends ChangeFile {
  patch?: string;
}

export interface GitHubRepoItem {
  fullName: string;
  name: string;
  url: string;
  description?: string;
  isPrivate?: boolean;
  updatedAt?: string;
  defaultBranch?: string;
}

export const SHARED_SKILLS = '__shared__';
export interface Skill {
  id: string;
  /** Owning project/crew id, or SHARED_SKILLS for all crew. */
  projectId: string;
  slug: string;
  title: string;
  summary: string;
  body: string;
  createdAt: number;
  updatedAt: number;
  unseen?: boolean;
}

/* Sandbox computers: Linux desktops in Docker on this Mac. */
/** 'office' is kept only so existing containers created earlier still list cleanly; new sandboxes offer 'chromium', 'dev' or 'custom'. */
export type SandboxImage = 'chromium' | 'dev' | 'custom' | 'office';
export type SandboxViewport = '1440x900' | '1920x1080' | '390x844';
export interface ExternalContainer {
  id: string;
  name: string;
  image: string;
  state: 'running' | 'stopped';
  hasNoVnc?: boolean;
}
export interface SandboxStorageInfo {
  totalBytes: number;
  baseBytes: number;
  cacheBytes: number;
  downloadsBytes: number;
}
export interface SandboxExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}
export interface ToolState {
  state: 'ok' | 'missing' | 'stopped';
  error?: string;
  /** Docker only: the Mac app that runs it here ("OrbStack", "Docker Desktop"), when known. */
  app?: string;
  /** Docker only: the app can open it (POST /api/computers/docker/open). */
  canOpen?: boolean;
}
export interface SandboxActor {
  projectId: string;
  taskId?: string;
  label?: string;
}
export interface SandboxActivity {
  current?: SandboxActor;
  queued: SandboxActor[];
}
export interface SandboxView {
  id: string;
  name: string;
  image: SandboxImage;
  imageName?: string;
  /** 'local' (Docker on this Mac), 'remote' (BYO VPS or Surfers Cloud paired via Relay), or 'mac' (My browser: Chrome on this Mac). */
  location?: 'local' | 'remote' | 'mac';
  /** My browser: which browser it runs, like "Google Chrome", and its bundle id. */
  browser?: string;
  browserId?: string;
  /** My browser: the Chromium browsers on this Mac it can use; tested ones are known to work. */
  browsers?: { id: string; name: string; version?: string; tested?: boolean }[];
  /** My browser: its profile exists, so sign-ins may be saved in it. */
  signedIn?: boolean;
  /** My browser on Ego Lite with "Use Ego's own tools" on: crew drive your everyday Ego Lite with its ego-browser CLI, not Surfers' screen. */
  egoTools?: boolean;
  /** Rough region reported by the Relay for a remote server, like "Frankfurt, DE". */
  place?: string;
  /** For remote servers waiting for approval: the 2-digit E2E key verification number. */
  pairNumber?: string;
  /** Custom Docker image ref when image === 'custom' (or attached container's image). */
  customImage?: string;
  /** True when attached to a user-owned Docker container (Remove detaches instead of docker rm -f). */
  attached?: boolean;
  /** Real Docker container name (e.g. surfers-sbx-<id> or an attached container's name). */
  containerName?: string;
  /** Configured screen viewport resolution. */
  viewport?: SandboxViewport;
  /** Lets crew run Linux commands via computer_exec and shows a Shell tab in the Computer pane. */
  shell?: boolean;
  /** Allows the sandbox to reach apps on this Mac via host.docker.internal. Off, it reaches neither them nor other containers. */
  localhostBridge?: boolean;
  /** Why the sandbox still reaches them although that's off: this Docker wouldn't take the setting. */
  networkError?: string;
  /** waiting: remote server waiting for 2-digit approval; offline: unreachable right now. */
  state: 'installing' | 'failed' | 'running' | 'stopped' | 'offline' | 'waiting';
  /** While installing: what is happening, or the error when it failed. When offline: why. */
  step?: string;
  progress?: number;
  /** True while a stopped sandbox is being woken up on demand by an agent action. */
  waking?: boolean;
  /** Approximate container disk footprint in bytes, when Docker reported it. */
  sizeBytes?: number;
  /** Which crew member is currently driving this sandbox, and any waiting in queue. */
  active?: SandboxActivity;
}
export interface PairCodeView {
  code: string;
  expiresAt: number;
  relayUrl: string;
  dockerCommand: string;
  scriptCommand: string;
}
export interface ComputersView {
  docker: ToolState;
  /** True while Surfers is auto-launching OrbStack / Docker Desktop on demand. */
  wakingDocker?: boolean;
  local: SandboxView[];
  /** Remote servers (BYO VPS or Surfers Cloud) paired to your Surfers account over the Relay. */
  remote?: SandboxView[];
  /** True when this Mac is signed in to Surfers and can mint pairing codes for remote servers. */
  relaySignedIn?: boolean;
  /** My browser (experimental), when it is turned on in Settings. */
  mac?: SandboxView;
}
/** A device on your account, as Settings, Devices lists it. */
export interface RelayDeviceView {
  id: string;
  name: string;
  kind: 'mac' | 'iphone' | 'computer' | 'viewer';
  /** This Mac. */
  me: boolean;
  /** Connected to the relay right now. */
  online: boolean;
  lastSeenAt: number | null;
  /** A phone signed up for notifications. */
  push?: boolean;
  /** Asks to join your account: allow or refuse it (the approve dialog, or Review). */
  waiting?: boolean;
  /** The 2-digit number it shows, worked out on this Mac from its public key. Only while waiting. */
  number?: string;
  /** "iPhone Air", as the device reports it. */
  model?: string;
  /** A rough place, like "Singapore", from where it signed in. */
  place?: string;
  createdAt?: number;
  /** It asked to get in without your other device: when it's in if you don't say no. Only while waiting. */
  waitUntil?: number;
  /** It got in that way, nobody having said no, and you haven't said on this Mac that it's yours. */
  gotIn?: boolean;
}
/** Waiting for another device of yours: the number both screens show, and when this one gets in without it (asked for). */
export interface RelayWaitView {
  number: string;
  until?: number;
}
/** The ways into a Surfers account. */
export type RelayMethod = 'apple' | 'google' | 'email';
/** One way into your Surfers account, with the email it verified (Settings, Account, Ways to sign in). */
export interface RelayLogin {
  method: RelayMethod;
  email: string | null;
}
/** What Surfers counts about this Mac (PUT /v1/me). Never chats, files, prompts or projects. */
export interface RelayCounts {
  appVersion?: string;
  osVersion?: string;
  model?: string;
  /** The AIs you connected, by name ("claude", "codex"). */
  ais?: string[];
}
/** Your Surfers account (the welcome, Settings, Accounts) and every device on it (Settings, Devices). */
export interface RelayView {
  /** Signed in and allowed: the app is yours to use. */
  signedIn: boolean;
  /** The app needs an account before it opens (off on the fake engine). */
  required?: boolean;
  /** The relay answered lately. False: offline, so signing in has to wait. Unknown at first. */
  reachable?: boolean;
  /** The ways in the relay offers, in the welcome's order. */
  offers?: RelayMethod[];
  /** "Continue offline" was picked on the welcome. */
  skipped?: boolean;
  /** Apple or Google is open in the browser and the Mac is waiting for you to finish. */
  signingIn?: { url: string; method?: 'apple' | 'google' };
  /** An email code went out; the welcome asks for it. testCode only on a local test relay. */
  email?: { address: string; testCode?: string };
  /** Signed in, but another device of yours must allow this Mac: the number both screens show. */
  waiting?: RelayWaitView;
  /** Another device said no, or nobody answered in time. */
  refused?: 'denied' | 'expired';
  account?: { id: string; email: string | null; name: string | null; methods?: RelayMethod[]; logins?: RelayLogin[] };
  /** Settings, "Link": Google or Apple is open in the browser to join this account. */
  linking?: { url: string; method: 'apple' | 'google' };
  /** The last link didn't work, like a Google account that already has its own Surfers account. */
  linkProblem?: { method: 'apple' | 'google'; message: string };
  /** This Mac holds a live connection to the relay. */
  connected: boolean;
  /** Something to say: a sign-in that didn't finish, or another copy of the app took over. */
  problem?: string;
  devices: RelayDeviceView[];
}

/** Lightweight counts pushed from a remote host computer so the account switcher shows status dots without fetching full state. */
export interface RemoteAccountSummary {
  working: number;
  needs: number;
  ready: number;
  unread: number;
}

/** One host computer (kind 'mac') reachable on a remote account. */
export interface RemoteHostView {
  id: string;
  name: string;
  online: boolean;
  lastSeenAt: number | null;
  osVersion?: string | null;
  model?: string | null;
  appVersion?: string | null;
  /** True when the host reported an older Surfers version (< 0.2.0) that cannot answer remote desktop viewers. */
  tooOld?: boolean;
}

/** A second Surfers account signed in on this computer as a remote viewer (runs on another computer). */
export interface RemoteAccountView {
  id: string;
  label: string;
  muteNotifications: boolean;
  account?: { id: string; email: string | null; name: string | null };
  deviceId?: string;
  connected: boolean;
  /** True only when the selected host is online and has actually answered a proxied request in this session. */
  live?: boolean;
  waiting?: RelayWaitView;
  refused?: 'denied' | 'expired';
  problem?: string;
  hosts: RemoteHostView[];
  /** The host computer currently selected (picked, else first online, else last seen). */
  host: RemoteHostView | null;
  summary?: RemoteAccountSummary;
}

/**
 * The model to use with an agent. With its list known: the one asked for (by id, name or Claude Code's short name)
 * when the list has it, else the AI's default, because a model it doesn't list isn't on your plan. Before the
 * list is known: the id asked for as is (its program decides, and a refusal is handled when the turn runs), or ''
 * for the AI's own default.
 */
export function pickModel(agent: AgentId, wanted: string | undefined, list: AgentModel[]): string {
  const w = (wanted || '').trim();
  const lw = w.toLowerCase();
  if (list.length) {
    const known = list.find((m) => m.id === w || m.label.toLowerCase() === lw || (!!m.alias && m.alias === lw));
    return (known || defaultModel(list)!).id;
  }
  if (agent === 'claude') return isClaudeId(w) ? w : '';
  return /^[\w.:\/-]{1,80}$/.test(w) && !/^claude-/.test(w) ? w : '';
}

/** Loosely the same name: "GPT 6.2 sol" for "gpt-6.2-sol" or "GPT-6.2 Sol". */
const sameName = (a: string, b: string) => a.toLowerCase().replace(/[\s_-]+/g, ' ').trim() === b.toLowerCase().replace(/[\s_-]+/g, ' ').trim();

/**
 * The agent and model a lead asked a task to run on, matched strictly: an id, name or short name an agent lists
 * (in the given agent when there is one, else in any), or a Claude id. With the agent named, an id the app doesn't
 * list yet goes through as is and the agent's own program decides. Undefined when nothing matches: the caller says
 * so instead of swapping in another model.
 */
export function findModel(wanted: string, lists: Partial<Record<AgentId, AgentModel[]>>, agent?: AgentId): { agent: AgentId; model: string } | undefined {
  const w = wanted.trim();
  if (!w) return undefined;
  const ids = agent ? [agent] : (Object.keys(lists) as AgentId[]);
  for (const a of ids) {
    const m = (lists[a] || []).find((x) => sameName(x.id, w) || sameName(x.label, w) || (!!x.alias && sameName(x.alias, w)));
    if (m) return { agent: a, model: m.id };
  }
  if ((!agent || agent === 'claude') && isClaudeId(w)) return { agent: 'claude', model: w };
  if (agent && agent !== 'claude' && /^[\w.:\/-]{1,80}$/.test(w) && !/^claude-/.test(w)) return { agent, model: w };
  return undefined;
}

/** The effort to use with a model: the one asked for when the model offers it, else the model's default, else the nearest it has. */
export function pickEffort(model: AgentModel | undefined, wanted: string | undefined): Effort {
  const all = ALL_EFFORTS.map((e) => e.id);
  const w = (ALL_EFFORTS.find((e) => e.id === wanted || e.label.toLowerCase() === String(wanted || '').toLowerCase())?.id || DEFAULT_EFFORT) as Effort;
  const has = model?.efforts || [];
  if (!has.length || has.includes(w)) return w;
  if (model?.defaultEffort && has.includes(model.defaultEffort) && !wanted) return model.defaultEffort;
  const at = all.indexOf(w);
  return has.reduce((best, e) => (Math.abs(all.indexOf(e) - at) < Math.abs(all.indexOf(best) - at) ? e : best), has[0]);
}

/** A Claude model id, like claude-opus-4-8 or claude-haiku-4-5-20251001. */
export const isClaudeId = (id: string) => /^claude-[a-z]+-\d+(?:-\d+)*$/.test(id);

/** "Opus 4.8" for claude-opus-4-8 (a date at the end is left out), for Claude ids no list knows. Undefined for anything else. */
export function claudeIdLabel(id: string): string | undefined {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(id);
  if (!m) return undefined;
  return m[1][0].toUpperCase() + m[1].slice(1) + ' ' + m[2] + (m[3] ? '.' + m[3] : '');
}

/** A model's name for the chat and menus. '' is the AI's default (named when its list is known); Claude ids no list knows get a name made from the id; other unknown ids show as they are. */
export function modelName(agent: AgentId | undefined, id: string, list: AgentModel[] = []): string {
  if (!id) return defaultModel(list)?.label || 'Default model';
  const known = list.find((m) => m.id === id)?.label;
  return known || ((agent || 'claude') === 'claude' ? claudeIdLabel(id) : undefined) || id;
}
