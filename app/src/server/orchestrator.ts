import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { AccessKind, CardSent, CrewNews, CrewTalk, PrCheck, DiffText, HostFile, PrDetails, RepoChanges, TaskChanges, Group, PlanItem, RoutineGithubEvent, SessionTokens, Thread, AgentBlock, AgentId, AgentModel, BackgroundJob, ChecklistItem, CopySettingsView, CopyView, DataMutation, DataStoreSnapshot, Effort, Folder, MemoryChange, Message, ModelStamp, NextStep, Note, QueuedPrompt, Routine, RoutineMissedPolicy, RoutineNotifyMode, RoutineSchedule, RunHealth, SortedFile, HeldHandoff, Project, PullRequest, ReviewFile, CommitAsView, CommitPerson, ReviewView, Task, Question, Run, Worktree, RoutineLifeTrigger, RoutineTrigger } from '../shared/types.js';
import { formatNextRun, formatTrigger, isLifeTrigger } from '../shared/routines.js';
import { RoutineManager } from './routines.js';
import { expandFolder, LifeTriggers } from './life-triggers.js';
import { SkillLibrary } from './skills.js';
import { DataStores, type MutateOutcome } from './data-store.js';
import { isAvatarAccessoryId, isAvatarId, suggestAvatar } from '../shared/avatars.js';
import { answersFrom, cleanDraft, formShape, messageFor, normalizeSpec, questionsOf } from './forms.js';
import { AUTOFIX_TRIES, COMMAND_MODES, DEFAULT_COMMANDS, EFFORTS, STATUS_LABEL, type CommandMode, AGENTS, defaultModel, isAgent, isClaudeId, modelName, pickEffort, pickModel, resetLabel, stillOffered, AGENT_IDS, ALL_EFFORTS, findModel } from '../shared/types.js';
import { clip } from '../shared/format.js';
import type { MainAgents } from './agents.js';
import { type DirtyHint, HttpError, Store, capChanged, newId } from './store.js';
import type { Engine, Permission, PreCheck, ToolSpec, TurnRequest, TurnResult } from './engine.js';
import type { Recorder } from './recorder.js';
import type { PlanUsageWatch } from './plan-usage.js';
import { isSignInError, signInLine } from './sign-in-errors.js';
import { checkCommand, riskOf, scratchOnly, type TaskPaths } from './safe-commands.js';
import { privacyQuestion, privacyRefusal, toolHit, type PrivacyHit, type PrivacyScope } from './mac-privacy.js';
import { Scratch } from './scratch.js';
import { QUIET_ROLES } from '../shared/run-at-end.js';
import { BackgroundJobs, JOB_QUIET_MS } from './bg-jobs.js';
import { CheckIns, checkInPrompt, isCheckIn, nativeBackground } from './bg-checkins.js';
import { computerRules, computerTools, LEAD_COMPUTER_TOOLS, type ComputerTarget } from './computer-tools.js';
import { siteAllowed, siteOf, MY_BROWSER_KEY } from '../shared/my-browser.js';
import type { ComputerAction } from './sandboxes.js';
import type { Secrets } from './secrets.js';
import type { McpLibrary } from './mcp.js';
import os from 'node:os';
import { isWin, linkDir, realPath, RM_TREE, unlinkDir, winSpellings, MAC, clearTemp, agentGitEnv, shellNote } from './platform.js';
import { ownsGit, addWorktree, addWorktreeFrom, addWorktreeOn, isAncestor, behindBase, copyChanges, workingChanges, branchExists, changedFiles as changedSince, changedNames, commitAll, copyFolders, describeFolder, ensureExcluded, fileDiff, folderMB, folderState, forkPoint, git, headBranch, listWorktrees, mergeBaseIn, mergeInto, prForkPoint, pushedBranches, worktreeBranches, removeWorktree, snapshot, uncommittedTop, cleanUnpushedMessages } from './git.js';
import { asBranchType, BRANCH_TYPES, branchesMadeBy, branchRuleMessage, guessType, pickBranch, validBranch } from './branches.js';
import { cloneNodeModules, copyInto, guessSetup, ignoredEnvFiles, runSetup } from './worktree-setup.js';
import { compareUrl, GitHub, hostFor, rollupChecks, type HostApi, type MergeMethod } from './hosts.js';
import { type GhRun, ghFetch, ghToken } from './gh-cli.js';
import { cleanCommitAs, commitBrief, commitEnv, gitPerson, type GitHubMe, pushRefusedForEmail, resolveCommitAs } from './commit-as.js';
import { NO_OPTIONS, NO_OPTIONS_CARD, NO_OPTIONS_PROMPT, coordSystem, crewAnswerSystem, crewHandMessage, crewRules, groupTaskRules, handoffMessage, leadSystem, plainTaskRules, taskModelChoices, taskSystem, type TaskAgentChoice } from './prompts.js';
import { ALL_NOTE, MORE_STEPS, sharedNote, STEP_LIMIT, STOP_STEPS, fixMentions, membersOf, mentionsAll, mentionsIn, threadMessages, threadTasks, threadTitle } from '../shared/groups.js';
import { hasDirectChat } from '../shared/active-chats.js';
import { cleanPicks, modelWords, pickFor, type ModelPick, type ModelSource, type ModelWords } from '../shared/model-words.js';
import { addUse, compactEnv, turnUse } from './token-use.js';
import { needsTrim, rulesAfter, TRIMMED } from './same-brain.js';
import { UsageLedger } from './usage-ledger.js';
import { RunTracker, newRun } from './runs.js';
import { ownToolName } from './tools-server.js';
import { Attachments, attachmentNote, type AttachedFile } from './attachments.js';
import { MemoryLibrary } from './memory.js';
import { cleanPath, titleFromPath } from '../shared/memory.js';
import { asksNothing, chooseQuestion, replyLine, replyText, waitsForPick } from '../shared/reply-text.js';
import { consumeRestartIntent } from './daemon.js';
import { TurnNotes, canBeNote, makesNotes } from '../shared/progress.js';
import { prOfTask, prStage } from '../shared/pr-status.js';
import { cleanCommitMessage, fallbackPrBody, prBody, prTextGap, prTextOf, stripAttribution, type PrText } from '../shared/pr-text.js';
import { orderByIds, sideIds } from '../shared/order.js';
import { HostHints, IN_FLIGHT, RateLimited, dueAt, nextDelay, pool } from './pr-poll.js';
import type { PrNudge } from './relay-crypto.js';
import { artifactMime, artifactTool, type ArtifactInput } from './artifacts.js';
import { macAppTools, type MacConfirm, type Osa } from './mac-apps.js';
import { readStatementTool } from './statements.js';
import { appOwner, botApps, groupApps, isApp } from '../shared/apps.js';
import type { DataScope } from './data-store.js';
import { askedBy, botThreads, quietTurn, threadBrief } from '../shared/bot-threads.js';
import { chatShape, stripBlocks } from '../shared/crew-chat.js';
import { chatSeesTasks } from '../shared/unread.js';
import type { ImageSize } from './openai.js';
import type { ImageMakers } from './image-makers.js';
import { SKIP_STEP, TRY_AGAIN, Workflows, advance, liveStep, prWords, stepLabel, stepTools, workflowDone, workflowRules, type PrOutcome } from './workflows.js';
import { logOpen, shellOpens } from './open-log.js';
import { LiveTexts, NO_LIVE, type LiveText } from './live-text.js';
import { EGO_OFF, egoCalls, egoSkill } from './ego-tools.js';
import { misnamedSpaces, spacePrefix } from './ego-watch.js';
import { PROOF_ASKED, PROOF_NUDGE, isCodePath, verifyCommand } from '../shared/proof.js';
import { repeatNote, repeatOf, rememberOffer } from '../shared/repeats.js';

/** The pull request description an agent writes (open_pr, merge, finish's pr, the lead's open_task_pr and merge_task). */
const PR_SHAPE = {
  problem: z.string().optional().describe('What was wrong or missing, in plain words for someone who has not seen the task. 1 to 3 sentences.'),
  solution: z.string().optional().describe('What the change does about it, in plain words, not a list of files. 1 to 3 sentences.'),
  examples: z.array(z.string()).max(6).optional().describe('2 or 3 concrete cases a person can picture, like "Two tasks ask a question while the app is hidden → the Dock icon shows 2".'),
  testing: z.array(z.string()).max(6).optional().describe('Optional: how it was checked, like "Added tests for the badge count; all tests pass".'),
  body: z.string().optional().describe("Only when the owner asked for a different format or wording: the whole description in Markdown, in their format. Leave problem, solution and examples out then."),
};
const PR_TEXT_RULE =
  'Pass the description as problem, solution and examples (testing is optional), written in plain words a person who never saw the task understands; the app turns them into the Problem, Solution and Examples sections. Never mention AI, Claude, Codex, Gemini, Grok or any assistant, and add no "Generated with" line or Co-Authored-By trailer.';

const FACES = ['k', 'r', 's', 'p'] as const;
const MERGE_METHODS = ['squash', 'merge', 'rebase'] as const;
/** How often a Ready task with no open pull request asks the host for one on its branch (settleReady). */
const LINK_EVERY = 5 * 60_000;
/** How long a settled task (merged, or finished with nothing to merge) stays Ready with nothing new before it resolves by itself. */
const QUIET_RESOLVE_MS = Number(process.env.AO_QUIET_RESOLVE_MS) || 3 * 864e5;
/** What a next step does, so the app can drop ones that can't happen (merge with nothing to merge, a second pull request). */
const NEXT_ACTIONS = ['merge', 'open_pr', 'screenshots', 'other'] as const;
/** The step that closes a task kept Ready with nothing to merge (files it made, or changes still coming). */
/** How a task was before you wrote to it after it finished: a question alone puts it back (backToReady). */
type AskedAfter = { status: 'ready' | 'done'; line: string; settled?: Task['settled']; reopenedAt?: number };
const MARK_DONE = (files: boolean): NextStep => ({ label: 'Mark it done', line: files ? 'Closes the task. Your files stay.' : 'Closes the task.' });
/** The owner's message says the task is done: the Mark it done step, or the same in a few words. */
export const saysDone = (s: string) => /^(mark (it|this|the task) (as )?(done|resolved)|mark (as )?(done|resolved)|close (it|this|the task)|resolve (it|this))[.!]*$/i.test(s.replace(/\s+/g, ' ').trim());
/** What an asked bot may use while it answers another bot (ask_crew): reading only. */
const CREW_READ_TOOLS = ['Read', 'Glob', 'Grep', 'LS', 'ToolSearch'];
/** How many questions one chat or task may put to the crew in CREW_ASK_WINDOW, so bots don't go round in circles. */
const CREW_ASK_LIMIT = 6;
const CREW_ASK_WINDOW = 30 * 60_000;
/** How many times one chat or task may hand work to the crew (hand_to_crew) in CREW_ASK_WINDOW. */
const CREW_HAND_LIMIT = 3;
/** The answers on the card that asks the owner's OK to hand work to another crew. */
const SEND_IT = 'Send it';
const NOT_NOW = 'Not now';
/** The owner's words say yes to a card that waits on their OK. */
const saysYes = (s: string) => /^\s*(yes|yeah|yep|ok|okay|sure|send( it)?|go( ahead)?|do it|please do)\b/i.test(s);
const READ_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'TodoWrite', 'Task', 'Agent', 'LS', 'ToolSearch'];
const WRITE_TOOLS = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'];
const ALLOW_FOR_TASK = 'Allow for this task';
/** Added to a task's [updates] line when the crew's chat already told the owner (Orchestrator.crewNews). */
const TOLD = ' The chat already told the owner this in your name, so don\'t repeat it unless they ask.';
/** Marker resolved into a permission waiter when the owner types a reply instead of clicking Allow/Deny. */
const OWNER_REPLY_PREFIX = '__ao_owner_reply__:';
/** What a question's call gets back when nobody takes its answer any more (dropWaiter). Not Allow, so an OK reads as no. */
const NO_ANSWER = 'No answer came.';

type Waiter = { questionId: string; resolve: (answer: string) => void };
/** A lead turn for a request a task passed on (hand_to_lead): the task, and what the lead did so far. */
type HandoffTurn = { task: Task; started: Task[]; sentBack: boolean; replied: boolean };
/** A lead turn for work another crew handed over (hand_to_crew): the talk, the tasks it started or sent it to, its replies. */
type CrewHandTurn = { talkId: string; started: Task[]; replies: Message[] };

/** Where show_artifact puts its card: the chat (a lead or a task), and the group an App made there belongs to. */
type ArtifactWhere = { projectId: string; taskId?: string; groupId?: string };

export class Orchestrator {
  private chains = new Map<string, Promise<unknown>>();
  /** Work started without awaiting it (a thread message starting its bots' tasks, a settled task's copies going), for idle(). */
  private loose = new Set<Promise<unknown>>();
  private waiters = new Map<string, Waiter>();
  /** Protected places ("Downloads folder") the owner allowed for a task, until the app restarts. */
  private privacyAllowed = new Map<string, Set<string>>();
  private aborts = new Map<string, AbortController>();
  private finished = new Set<string>();
  /** Tasks whose turn already put its reply in a plain crew chat (plainReply): a summary after it would say it twice. */
  private plainTold = new Set<string>();
  /** A plain chat's summary or pick that came mid-turn: said when the turn ends, unless the task's own reply is. */
  private plainWaiting = new Map<string, { kind: CrewNews['kind']; text: string; ask?: string }>();
  /** Tasks whose running turn has already written a choice card (`> [!CHOOSE]`), so finish knows whether the owner has options. */
  private cardShown = new Set<string>();
  /** Tasks finish already asked to run the project's checks since they last finished (proofNudge): never twice. */
  private proofAsked = new Set<string>();
  /** Check commands still running in a turn, by the tool call's id: the task, so their result can say passed or failed. */
  private checkCalls = new Map<string, string>();
  /** A one-time note for the lead's next turn: the owner's request repeats earlier ones (shared/repeats.ts). */
  private repeatNotes = new Map<string, string>();
  /** Task turns queued or running, per task. A task counts as busy from the moment its turn is queued (queueTurn). */
  private turnsLeft = new Map<string, number>();
  /** Lead turns queued or running, per project. */
  private leadTurnsLeft = new Map<string, number>();
  /** Dedup keys for client-retried sends (e.g. phone offline outbox). */
  private seenKeys = new Set<string>();
  /** Tasks you messaged while they were Ready or Done, and how they were. If the reply changes nothing, they go back to that quietly. */
  private askedAfterReady = new Map<string, AskedAfter>();
  /** QUIET_RESOLVE_MS; tests shorten it. */
  quietResolveMs = QUIET_RESOLVE_MS;
  /** A job that printed nothing for this long has its task woken once (checkJobs). Tests shorten it. */
  jobQuietMs = JOB_QUIET_MS;
  /** How long a task may say Working with nothing running before the app says so (checkIdle). Tests shorten it. */
  idleWorkingMs = 90_000;
  /** Since when each task has said Working with nothing behind it. */
  private idleSince = new Map<string, number>();
  /** For those tasks, during their turn: how things looked when the turn started. */
  private lookBefore = new Map<string, string>();
  /** Tasks or leads you stopped, deleted, or interjected mid-turn, so their turn ends cleanly. */
  private halted = new Map<string, 'stopped' | 'deleted' | 'interjected'>();
  /** Per project, the lead turn running now for a request a task passed on, and what the lead did about it so far. */
  private handoffs = new Map<string, HandoffTurn>();
  /** Per project, the lead turn running now for work another crew handed it (hand_to_crew), and what it did so far. */
  private crewHands = new Map<string, CrewHandTurn>();
  /** Thread tasks a bot asked something with ask_bot: the asking bots hear the answer when the turn ends. */
  private askedBy = new Map<string, string[]>();
  /** The models your latest message in each thread picked (words and taps), for the bots it wakes, by thread id. */
  private ownerPicks = new Map<string, { words: ModelWords; taps: Record<string, ModelPick> }>();
  /** The coordinator's session totals per thread, to count each turn's tokens. */
  private coordUse = new Map<string, SessionTokens>();
  private prTimer: NodeJS.Timeout | null = null;
  private scheduleTimer: NodeJS.Timeout | null = null;
  private polling = false;
  /** ETags and rate limits per host, kept while the app runs. */
  private hints: Partial<Record<PullRequest['host'], HostHints>> = { github: new HostHints(), bitbucket: new HostHints() };
  /** When each open pull request was last asked about. */
  private prChecked = new Map<string, number>();
  /** When each Ready task last looked for pull requests on its branch during a check (settleReady). */
  private prLinked = new Map<string, number>();
  /** The check running now, and one more queued behind it (never more), so checks don't overlap. */
  private prRun?: Promise<void>;
  private prAgain?: Promise<void>;
  private prForce = false;
  /** The sandbox computer a project picked, if it can be reached. Set by main. */
  computerFor: (p: Project, task?: Task) => Promise<ComputerTarget | null> = async () => null;
  /** Whether a project's crew drive the owner's everyday Ego Lite with Ego's own ego-browser CLI (ego-tools.ts). Set by main. */
  egoMode: (p: Project) => boolean = () => false;
  /** When each crew member last ran ego-browser (as far as Surfers sees), to tell whose new Task Space is whose. */
  private egoSeen = new Map<string, number>();
  egoAt(projectId: string): number | undefined {
    return this.egoSeen.get(projectId);
  }
  /** The MCP server library from Settings. Set by main; tests may leave it out. */
  mcp?: McpLibrary;
  recorder?: Recorder;
  /** Picks the image maker (OpenAI, a model on this Mac, your own server) for make_image. Set by main; tests may leave it out. */
  makers?: ImageMakers;
  /** The main agents (Claude, ChatGPT, Grok, Gemini): their API keys and model lists. Set by main; tests may leave it out. */
  agents?: MainAgents;
  /** Plan limits for the AIs that report them (Claude Code, Codex). Set by main; tests may leave it out. */
  usage?: PlanUsageWatch;
  /** Watchdog thresholds (ms) and transient-error retry backoff delays. Overridable in tests. */
  /** The gh CLI: the app's only way to GitHub (pull requests, merging, checks). Set by main. */
  gh?: GhRun;
  watchdogSlowMs = 45_000;
  watchdogStallMs = 180_000;
  /** Silence while a tool call is open is the tool at work (a long command), not the AI: only this much of it counts as stalled. */
  watchdogToolMs = 30 * 60_000;
  /** Stalled this long, you get a notification (RunHealth.long). */
  watchdogNotifyMs = 10 * 60_000;
  retryDelays = [3_000, 10_000, 30_000];
  /** How long an asked bot gets to answer another bot (ask_crew). Overridable in tests. */
  crewAnswerMs = 180_000;
  /** Runs the Mac app tools' scripts (mac-apps.ts). Tests put a fake here, so the owner's real apps are never touched. */
  osa?: Osa;
  /** Which system the Mac app tools think they're on. Tests set it. */
  platform: NodeJS.Platform = process.platform;

  constructor(
    private store: Store,
    private engine: Engine,
    private secrets: Secrets,
    private fx: typeof fetch = fetch,
  ) {
    this.files = new Attachments(store.dir);
    this.dataStores = new DataStores(store.dir);
    this.usageLog = new UsageLedger(store.dir, store.data.messages);
    this.memory = new MemoryLibrary(() => this.store.data, () => this.store.changed());
    this.skills = new SkillLibrary(() => this.store.data, () => this.store.changed());
    this.workflows = new Workflows(store.data, () => this.store.changed());
    this.routines = new RoutineManager(store);
    this.life = new LifeTriggers(
      this.routines,
      {
        isTaskOpen: (id) => this.isTaskOpen(id),
        held: (r) => {
          const p = this.data.projects.find((x) => x.id === r.projectId);
          const until = p ? this.usage?.limited(p.agent || 'claude') : undefined;
          return !p || (!!until && until > Date.now());
        },
        fire: (r, brief) => this.fireRoutine(r, Date.now(), 0, brief),
      },
      { file: path.join(store.dir, 'life-triggers.json'), fetch: (...a) => this.fx(...a) },
    );
    this.jobs.onChange = () => {
      const list = this.jobs.list();
      if (list.length) this.store.data.jobs = list;
      else delete this.store.data.jobs;
      this.store.changed();
    };
    this.jobs.onExit = (job) => this.onJobExit(job);
    this.recoverCut();
  }

  private modelsFor(a: AgentId): AgentModel[] {
    return this.agents?.modelsOf(a).list || [];
  }

  /**
   * After an AI's model list changes (a plan upgrade or downgrade, or its maker dropping a model), every project and
   * open task on a model it no longer offers carries on with the AI's default, and says so in its chat. A turn
   * already running keeps going; the next one uses the new model.
   */
  fitModels(a: AgentId): void {
    for (const p of this.data.projects) if ((p.agent || 'claude') === a) this.fitModel({ projectId: p.id });
    for (const t of this.data.tasks) if (t.status !== 'done' && (t.agent || 'claude') === a) this.fitModel({ projectId: t.projectId, taskId: t.id });
  }

  /** Moves one lead or task off a model its AI no longer offers. Returns the model to run now. */
  private fitModel(where: { projectId: string; taskId?: string }): string | undefined {
    const t = where.taskId ? this.data.tasks.find((x) => x.id === where.taskId) : undefined;
    const p = this.data.projects.find((x) => x.id === where.projectId);
    const owner = t || p;
    if (!owner) return undefined;
    const a: AgentId = owner.agent || 'claude';
    const list = this.modelsFor(a);
    if (stillOffered(list, owner.model)) return owner.model;
    const was = this.agents?.labelOf(a, owner.model || '') || modelName(a, owner.model || '', list);
    const next = defaultModel(list)!;
    owner.model = next.id;
    owner.effort = pickEffort(next, owner.effort);
    this.addMessage({ ...where, role: 'system', text: `${was} isn't available on your ${AGENTS[a].label} plan any more, so this carries on with ${next.label}.` });
    this.store.changed();
    return owner.model;
  }

  /** A Claude model asked for by id, name or Claude Code's short name: one Claude Code lists, or any Claude id (Claude Code decides). */
  private claudeModel(m?: string): string | undefined {
    if (!m) return undefined;
    const lw = m.trim().toLowerCase();
    const x = this.modelsFor('claude').find((o) => o.id === m.trim() || o.label.toLowerCase() === lw || o.alias === lw);
    return x?.id || (isClaudeId(m.trim()) ? m.trim() : undefined);
  }

  /** The connected AIs and their models, for reading model words in your messages. */
  private async modelSources(): Promise<ModelSource[]> {
    const out: ModelSource[] = [];
    for (const a of AGENT_IDS) if (!this.agents || (await this.agents.ready(a))) out.push({ agent: a, models: this.modelsFor(a) });
    return out;
  }

  /** A model and effort the agent offers, from what was asked for. */
  private chooseModel(a: AgentId, model: string | undefined, effort: string | undefined): { model: string; effort: Effort } {
    const list = this.modelsFor(a);
    const m = pickModel(a, model, list);
    return { model: m, effort: pickEffort(list.find((x) => x.id === m), effort) };
  }

  /** Every AI a lead can start a task on, with its models and why it can't take one now. Without the agents list (tests), all can. */
  private async taskChoices(): Promise<TaskAgentChoice[]> {
    return Promise.all(
      AGENT_IDS.map(async (agent) => {
        const until = this.usage?.limited(agent);
        const off = this.agents && !(await this.agents.ready(agent)) ? 'not connected' : undefined;
        // A reached limit never refuses a task: the AI itself says no if it must. The lead just gets a heads-up.
        const warn = off ? undefined : until ? `out of usage until ${resetLabel(until)}, may fail` : this.usage?.warning(agent);
        return { agent, models: this.modelsFor(agent), ...(off ? { off } : {}), ...(warn ? { warn } : {}) };
      }),
    );
  }

  /**
   * When a lead or task moves to another agent, the new agent can't open the old one's session. Its first turn
   * starts with the conversation so far, so it can carry on. 'trim': the same agent's session grew too long and starts
   * over (same-brain.ts).
   */
  private recap(projectId: string, taskId: string | undefined, to: AgentId, why: 'switch' | 'trim' = 'switch'): string {
    const msgs = this.data.messages.filter((m) => m.projectId === projectId && (m.taskId || undefined) === taskId && (m.role === 'user' || m.role === 'assistant') && m.text?.trim());
    const lines: string[] = [];
    let size = 0;
    for (let i = msgs.length - 1; i >= 0 && lines.length < 30; i--) {
      const m = msgs[i];
      const line = (m.role === 'user' ? 'Owner: ' : 'Agent: ') + m.text.trim().replace(/\s+/g, ' ').slice(0, 800);
      if (size + line.length > 12000) break;
      lines.unshift(line);
      size += line.length;
    }
    if (!lines.length) return '';
    const start = why === 'trim' ? `[Your earlier session grew long, so this is a new one.` : `[You are taking over this conversation from another agent; you are now ${AGENTS[to].label}.`;
    return `${start} The conversation so far, oldest first:]\n${lines.join('\n')}\n[End of the conversation so far. Continue from here.]\n\n`;
  }

  /** Which AI and model run a turn, for the replies it writes. */
  private stampOf(agent: AgentId, model: string, effort?: Effort): ModelStamp {
    return { agent, model, ...(effort ? { effort } : {}), label: this.agents?.labelOf(agent, model || '') || modelName(agent, model || '', this.modelsFor(agent)) };
  }

  /**
   * What a task's first turn on another AI starts with: the new AI can't open the old one's session. The short
   * handover is the brief, the last summary, the Fixed and left list, the files it changed and the recent messages;
   * 'full' (t.handover) is the whole conversation instead of the recent part, which costs more on every later turn.
   * 'trim': the same agent's session grew too long, so it starts over from the short handover (same-brain.ts).
   */
  private async handover(t: Task, to: AgentId, why: 'switch' | 'trim' = 'switch'): Promise<string> {
    const full = why === 'switch' && t.handover === 'full';
    const msgs = this.data.messages.filter((m) => m.taskId === t.id && (m.role === 'user' || m.role === 'assistant') && m.text?.trim());
    const lines: string[] = [];
    let size = 0;
    for (let i = msgs.length - 1; i >= 0 && (full || lines.length < 30); i--) {
      const m = msgs[i];
      const text = m.text.trim();
      const line = (m.role === 'user' ? 'Owner: ' : 'Agent: ') + (full ? text : text.replace(/\s+/g, ' ').slice(0, 800));
      if (size + line.length > (full ? 600_000 : 12_000)) break;
      lines.unshift(line);
      size += line.length;
    }
    const files: string[] = [];
    for (const w of t.worktrees.filter((x) => !x.removed && !x.merged)) {
      const list = await changedFiles(w).catch(() => []);
      for (const f of list.slice(0, 40)) files.push(`${w.folderName}/${f.path}`);
    }
    const list = (t.checklist || []).map((x) => `- [${x.done ? 'x' : ' '}] ${x.text}`).join('\n');
    return (
      (why === 'trim'
        ? `[Your earlier session on this task grew long, so this is a new one. This is the handover from it:]\n`
        : `[You are taking over this task from another agent; you are now ${AGENTS[to].label}. Its earlier session can't be opened, so this is the handover:]\n`) +
      `Brief: ${t.brief.replace(/\s+/g, ' ').slice(0, 3000)}\n` +
      (t.summary ? `Last summary: ${t.summary}\n` : '') +
      (list ? `Fixed and left list:\n${list}\n` : '') +
      (files.length ? `Files changed so far (look at them before going on):\n${files.map((f) => '- ' + f).join('\n')}\n` : '') +
      (lines.length ? `The conversation${full ? '' : ', most recent part'}, oldest first:\n${lines.join('\n')}\n` : '') +
      `[End of the handover. Continue from here.]\n\n`
    );
  }

  /**
   * A task moved to another model or AI: a line in its chat, or in its thread for a group task, with from → to.
   * Picking again before its next reply changes that same line; picking back to where it was removes it.
   */
  private noteSwitch(t: Task, from: ModelStamp) {
    const to = this.stampOf(t.agent || 'claude', t.model, t.effort);
    const th = t.threadId ? this.threadList.find((x) => x.id === t.threadId) : undefined;
    const where = th ? { projectId: th.groupId, groupId: th.groupId, threadId: th.id } : { projectId: t.projectId, taskId: t.id };
    const chat = this.data.messages.filter((m) => (th ? m.threadId === th.id : m.taskId === t.id && !m.threadId));
    const prev = [...chat].reverse().find((m) => m.switched?.taskId === t.id);
    // Still waiting on its next reply: the earlier line is updated, keeping where it started from.
    const open = prev && !chat.some((m) => m.at > prev.at && m.role === 'assistant' && (th ? m.botId === t.projectId : true));
    const start = open ? prev!.switched!.from : from;
    if (open) this.data.messages.splice(this.data.messages.indexOf(prev!), 1);
    if (start.agent === to.agent && (start.model || '') === (to.model || '')) return this.store.changed();
    const bot = this.data.projects.find((p) => p.id === t.projectId);
    const text = `${bot?.name || 'This task'} switched from ${start.label} to ${to.label}` + (start.agent !== to.agent ? `, with a handover of the work so far` : '') + '.';
    this.addMessage({ ...where, role: 'system', text, switched: { botId: t.projectId, taskId: t.id, from: start, to } });
  }

  /**
   * For a task whose program can't open its earlier session (it was cleared, or the program doesn't keep them):
   * the conversation so far, shortened, plus its Fixed and left list, so a fresh session carries on.
   */
  private resumeRecap(t: Task): string {
    const msgs = this.data.messages.filter((m) => m.taskId === t.id && (m.role === 'user' || m.role === 'assistant') && m.text?.trim());
    const lines: string[] = [];
    let size = 0;
    for (let i = msgs.length - 1; i >= 0 && lines.length < 20; i--) {
      const line = (msgs[i].role === 'user' ? 'Owner: ' : 'You: ') + msgs[i].text.trim().replace(/\s+/g, ' ').slice(0, 500);
      if (size + line.length > 6000) break;
      lines.unshift(line);
      size += line.length;
    }
    const list = (t.checklist || []).map((x) => `- [${x.done ? 'x' : ' '}] ${x.text}`).join('\n');
    return (
      `[Your earlier session on this task couldn't be opened, so this is a new one. What happened before, shortened:]\n` +
      `Brief: ${t.brief.replace(/\s+/g, ' ').slice(0, 1500)}\n` +
      (t.summary ? `Your last summary: ${t.summary}\n` : '') +
      (lines.length ? `The conversation, oldest first:\n${lines.join('\n')}\n` : '') +
      (list ? `Your Fixed and left list:\n${list}\n` : '') +
      `[End of the recap. Carry on from here.]\n\n`
    );
  }

  /**
   * Right after a start nothing is running, so nothing may look like it is. Work the app was doing when
   * it quit or crashed says it was cut off and offers Continue, which resumes the same Claude session.
   */
  private recoverCut() {
    const cut = this.store.cutOff || { leads: [], tasks: [] };
    for (const t of this.data.tasks) {
      // A setup command interrupted by a quit/crash is no longer running.
      for (const s of t.setup || []) if (s.running) s.running = false;
      // A permission card has nobody waiting for its answer any more: the turn that asked is gone.
      const lostAsk = t.question?.kind === 'permission';
      if (t.status !== 'working' && !lostAsk) continue;
      this.setQuestion(t, {
        kind: 'error',
        text: lostAsk
          ? 'The app was closed while this task waited for your OK, so it stopped. Continue to pick up where it left off.'
          : 'The app was closed while this task was working, so it stopped partway. Continue to pick up where it left off.',
        options: ['Continue'],
      });
    }
    for (const id of cut.leads) {
      const p = this.data.projects.find((x) => x.id === id);
      if (!p) continue;
      p.pending.push('The app was closed partway through your last turn, so it stopped before you finished.');
      this.addMessage({ projectId: p.id, role: 'system', text: 'The app was closed before this finished.', resume: true });
    }
    // A crew's question still waiting on an answer when the app quit gets none now.
    for (const m of this.data.messages) if (m.talk?.state === 'asking') m.talk = { ...m.talk, state: 'failed', doneAt: m.at };
    // Work handed to a crew whose turn on it was cut off (not waiting for its AI, no task carrying it) won't finish now.
    const held = new Set(this.data.projects.flatMap((p) => (p.heldHandoffs || []).map((h) => h.talkId)));
    for (const m of this.data.messages) {
      const k = m.talk;
      if (k?.kind === 'hand' && (k.state === 'sent' || k.state === 'working') && !k.taskIds?.length && !held.has(k.id)) m.talk = { ...k, state: 'failed', doneAt: Date.now() };
    }
    // Queued follow-ups left over from a previous launch stay visible in the tray, paused until you resume or send them.
    for (const q of this.data.queued || []) {
      if (q.kind === 'next' && !q.paused) q.paused = true;
    }
  }

  /** Per-bot/project lightweight JSON data stores backing live artifacts (window.surfers.data). */
  readonly dataStores: DataStores;
  /** Tokens by day, AI, chat and task, for Settings, Usage. */
  readonly usageLog: UsageLedger;
  /** Called whenever a project's live data store changes, so SSE and relay notify open artifacts. */
  onDataChanged?: (projectId: string) => void;
  /** A reply being written (M06): open Mac windows draw it as a live bubble. Passing only: not stored, not relayed. */
  onLive?: (ev: LiveText) => void;
  /** Replies being written, per chat (live-text.ts). */
  readonly live = new LiveTexts((ev) => this.onLive?.(ev));
  /** A turn whose words show in another chat than its where says (a group's coordinator writes in its thread). */
  private liveKeyOf = new WeakMap<AbortSignal, string>();
  /** Each project's memory library and the shared one. */
  readonly memory: MemoryLibrary;
  readonly skills: SkillLibrary;

  /** Files attached to chat messages, per project. */
  readonly files: Attachments;
  /** Each task's folder for temporary files, its TMPDIR. Tests point it elsewhere. */
  scratch = new Scratch();
  /** App-managed background jobs started by tasks (survive across turns and report back on exit). */
  readonly jobs = new BackgroundJobs();
  /** Check-ins on Claude's own background work a task left running when its turn ended (bg-checkins.ts). */
  readonly checkIns = new CheckIns((id, n, labels) => this.checkInDue(id, n, labels), Number(process.env.AO_CHECK_IN_MS) || undefined);
  /** Claude's own background work started in each task's current turn, by label. */
  private nativeBg = new Map<string, string[]>();
  readonly workflows: Workflows;
  readonly routines: RoutineManager;
  /** Watches folders, pages, Mail and Calendar for routines that start when something happens (life-triggers.ts). */
  readonly life: LifeTriggers;

  get data() {
    return this.store.data;
  }

  /**
   * Checks open pull requests on their host: once right away, then each about every 45 seconds on GitHub and
   * 2 minutes on Bitbucket (or slower when the host asks), and every 5 minutes with none open.
   */
  /** firstPrs: check pull requests now; false leaves the first check to checkPrsNow (a start-up chore). */
  startPolling(firstPrs = true) {
    this.polling = true;
    if (firstPrs) this.schedulePrs(0);
    if (!this.scheduleTimer) {
      this.scheduleTimer = setInterval(() => {
        this.checkScheduled();
        this.resolveQuiet();
        this.checkIdle();
        this.checkJobs();
      }, 5_000);
      this.scheduleTimer.unref?.();
    }
    this.checkScheduled();
    this.resolveQuiet();
  }

  /** Returns true when this GitHub repo is covered by live GitHub App webhooks via Relay (drops poll to 10-min safety net). */
  isWebhookCovered: (owner: string, repo: string) => boolean = () => false;
  /** Returns true when a daemon build update is draining active work before swapping; pauses new scheduled triggers. */
  isDraining?: () => boolean;

  /** Active agent work that should finish before a drain-swap restarts the daemon. */
  activeWork(): { count: number; tasks: string[]; leads: string[]; jobs: number } {
    const tasks = this.data.tasks.filter((t) => t.busy && t.status === 'working').map((t) => t.id);
    const leads = this.data.projects.filter((p) => p.leadBusy).map((p) => p.id);
    const jobs = this.jobs.list().filter((j) => j.status === 'running').length;
    return { count: tasks.length + leads.length + jobs, tasks, leads, jobs };
  }

  /**
   * After a planned restart (forced daemon swap or in-app update), automatically resumes tasks and leads
   * that were actively working when the restart happened, instead of leaving them on the Continue card.
   * Tasks waiting on a permission prompt or user question stay Needs you.
   */
  autoResumePlanned(): number {
    const intent = consumeRestartIntent(this.store.dir);
    if (!intent) return 0;
    const taskIds = new Set(intent.tasks);
    const leadIds = new Set(intent.leads);
    let resumed = 0;
    for (const t of this.data.tasks) {
      if (!taskIds.has(t.id)) continue;
      if (t.question?.kind !== 'error' || !t.question.text.startsWith('The app was closed while this task was working')) continue;
      t.question = undefined;
      t.status = 'working';
      t.line = 'Continuing after update…';
      t.updatedAt = Date.now();
      for (const q of this.data.queued || []) {
        if (q.kind === 'next' && q.paused && q.projectId === t.projectId && q.taskId === t.id) q.paused = false;
      }
      this.queueTurn(t, () => this.taskTurn(t, 'Surfers restarted to apply an update while you were working. Continue where you left off.'));
      resumed += 1;
    }
    for (const p of this.data.projects) {
      if (!leadIds.has(p.id)) continue;
      const last = [...this.data.messages].reverse().find((m) => m.projectId === p.id && !m.taskId);
      if (last?.role === 'system' && last.resume) {
        const idx = this.data.messages.indexOf(last);
        if (idx >= 0) this.data.messages.splice(idx, 1);
      }
      if (p.pending.length) {
        void this.release(p);
        resumed += 1;
      }
    }
    if (resumed > 0) this.store.changed();
    return resumed;
  }

  /** Re-evaluates the PR poll timer after webhook coverage changes (Relay connect/disconnect or GitHub App install/remove). */
  reschedulePrs() {
    this.schedulePrs();
  }

  private prHasWebhook(pr: PullRequest): boolean {
    if (pr.host !== 'github') return false;
    const folder = this.data.projects.find((p) => p.id === pr.projectId)?.folders.find((f) => f.name === pr.folderName);
    return !!(folder?.owner && folder?.repo && this.isWebhookCovered(folder.owner, folder.repo));
  }

  private schedulePrs(ms?: number) {
    if (!this.polling) return;
    if (this.prTimer) clearTimeout(this.prTimer);
    const wait = ms ?? nextDelay(this.livePrs(), this.prChecked, (h) => this.hints[h], Date.now(), (pr) => this.prHasWebhook(pr));
    this.prTimer = setTimeout(() => void this.refreshPrs(false).catch(() => undefined), wait);
    this.prTimer.unref();
  }

  stop() {
    this.polling = false;
    if (this.prTimer) clearTimeout(this.prTimer);
    if (this.scheduleTimer) clearInterval(this.scheduleTimer);
    this.scheduleTimer = null;
    this.jobs.stopAll();
    this.checkIns.cancelAll();
    this.life.stop();
    for (const a of this.aborts.values()) a.abort();
  }

  /** Resolves once every queued turn has finished. Used by tests. */
  async idle(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      const all = [...this.chains.values(), ...this.loose];
      await Promise.allSettled(all);
      if ([...this.chains.values(), ...this.loose].every((c) => all.includes(c))) return;
    }
  }

  /** Keeps a promise nobody awaits in loose until it settles, so idle() waits for it (and the turns it queues). */
  private loosely<T>(p: Promise<T>): Promise<T> {
    this.loose.add(p);
    void p.then(
      () => this.loose.delete(p),
      () => this.loose.delete(p),
    );
    return p;
  }

  // ---------- projects ----------

  async createProject(input: { name: string; kind?: string; job?: string; folders?: string[]; agent?: string; model?: string; effort?: string; mcp?: string[]; avatar?: string; avatarAccessory?: string; workflow?: string | null; hiddenFromSidebar?: boolean }): Promise<Project> {
    // Everything new is a bot; the kind only tells older iPhones where to list it.
    const kind = 'bot';
    const name = (input.name || '').trim();
    if (!name) throw new HttpError(400, 'Give the bot a name');
    const job = (input.job || '').trim();
    const folders = await this.describeAll(input.folders || []);
    const agent: AgentId = isAgent(input.agent) ? input.agent : this.agents?.default || 'claude';
    const chosen = this.chooseModel(agent, input.model, input.effort);
    const p: Project = {
      id: newId('p'),
      kind,
      name,
      ...(job ? { job } : {}),
      face: FACES[this.data.projects.length % FACES.length],
      avatar: isAvatarId(input.avatar) ? input.avatar : suggestAvatar(name + ' ' + job),
      ...(isAvatarAccessoryId(input.avatarAccessory) ? { avatarAccessory: input.avatarAccessory } : {}),
      ...(input.hiddenFromSidebar ? { hiddenFromSidebar: true } : {}),
      folders,
      agent,
      model: chosen.model,
      effort: chosen.effort,
      leadBusy: false,
      pending: [],
      createdAt: Date.now(),
      lastActivity: Date.now(),
      lastLine: 'Nothing running',
      seenAt: Date.now(),
      mcp: input.mcp ? this.validMcp(input.mcp) : this.mcp?.defaults() || [],
    };
    // New projects and bots start on your default workflow, unless the New dialog picked one (or none).
    const wf = input.workflow === undefined ? this.data.settings?.defaultWorkflow : input.workflow;
    if (wf && this.workflows.get(wf)) p.workflow = wf;
    this.data.projects.unshift(p);
    this.store.changed();
    return p;
  }

  /**
   * The sidebar order is the owner's own: one list of bots and groups. The listed ids (bots and groups, mixed)
   * go first, in that order, then the rest as they were. Unknown ids are ignored. Snapshots send it as `sideOrder`,
   * and send projects (and groups) in the same order for phones that only know projects. New ones go on top.
   */
  orderProjects(ids: unknown): string[] {
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw new HttpError(400, 'ids must be a list of bot and group ids');
    const now = sideIds(this.data.projects, this.groupList, this.data.sideOrder);
    const next = orderByIds(now.map((id) => ({ id })), ids as string[]).map((x) => x.id);
    this.data.sideOrder = next;
    this.data.projects = orderByIds(this.data.projects, next);
    this.data.groups = orderByIds(this.groupList, next);
    this.store.changed();
    return next;
  }

  async updateProject(id: string, patch: { name?: string; job?: string; folders?: string[]; removeAnyway?: boolean; canChange?: Record<string, boolean>; agent?: string; model?: string; effort?: string; computer?: string | null; browserSites?: string[]; mcp?: string[]; commands?: string; allowCommands?: string[]; images?: boolean; madeBy?: string | null; avatar?: string; avatarAccessory?: string | null; workIn?: string; setup?: Record<string, string | null>; copyFiles?: string[] | null; keepMergedBranches?: boolean; workflow?: string | null; hiddenFromSidebar?: boolean; pinned?: boolean; muted?: boolean }): Promise<Project> {
    const p = this.store.project(id);
    if (patch.pinned !== undefined) {
      if (!patch.pinned) delete p.pinnedAt;
      else if (!p.pinnedAt) p.pinnedAt = Date.now();
    }
    if (patch.muted !== undefined) {
      if (patch.muted) p.muted = true;
      else delete p.muted;
    }
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw new HttpError(400, 'Give the bot a name');
      p.name = patch.name.trim();
    }
    if (patch.job !== undefined) p.job = patch.job.trim().slice(0, 2000) || undefined;
    if (patch.avatar !== undefined) {
      if (!isAvatarId(patch.avatar)) throw new HttpError(400, 'Unknown avatar');
      p.avatar = patch.avatar;
    }
    if (patch.avatarAccessory !== undefined) {
      if (patch.avatarAccessory === null || patch.avatarAccessory === '') delete p.avatarAccessory;
      else if (!isAvatarAccessoryId(patch.avatarAccessory)) throw new HttpError(400, 'Unknown accessory');
      else p.avatarAccessory = patch.avatarAccessory;
    }
    if (patch.folders) {
      const next = await this.describeAll(patch.folders);
      const removed = p.folders.filter((f) => !next.some((n) => n.path === f.path));
      const busy = this.data.tasks.filter((t) => t.projectId === id && t.status !== 'done' && removed.some((r) => t.folders.includes(r.path)));
      // The window offers Remove anyway with the list; the phone and older windows show the words.
      if (busy.length && !patch.removeAnyway)
        throw new HttpError(409, `${busy.length === 1 ? 'An open task uses' : busy.length + ' open tasks use'} ${removed.map((r) => r.name).join(', ')}. Finish or merge ${busy.length === 1 ? 'it' : 'them'} first, or remove it anyway.`, {
          code: 'folder_in_use',
          tasks: busy.map((t) => ({ id: t.id, title: t.title, only: t.folders.every((f) => removed.some((r) => r.path === f)) })),
        });
      // A folder that stays keeps whether the bot may change it.
      for (const f of next) if (p.folders.find((o) => o.path === f.path)?.canChange && !f.isGit) f.canChange = true;
      p.folders = next;
      if (busy.length) await this.dropFolders(busy, removed);
    }
    if (patch.canChange !== undefined) {
      if (!patch.canChange || typeof patch.canChange !== 'object') throw new HttpError(400, 'canChange is { folder path: true or false }');
      for (const [k, v] of Object.entries(patch.canChange)) {
        const f = p.folders.find((x) => x.path === k);
        if (!f) throw new HttpError(400, 'That folder is not one of this bot\'s');
        if (v && !f.isGit) f.canChange = true;
        else delete f.canChange;
      }
    }
    if (patch.agent !== undefined && !isAgent(patch.agent)) throw new HttpError(400, 'Unknown agent');
    if ((patch.agent !== undefined && patch.agent !== (p.agent || 'claude')) || patch.model !== undefined || patch.effort !== undefined) {
      const agent = (patch.agent as AgentId | undefined) || p.agent || 'claude';
      const moved = agent !== (p.agent || 'claude');
      // A Claude model name that isn't one keeps the current model, as before.
      const model = patch.model !== undefined ? (agent === 'claude' && !this.claudeModel(patch.model) ? p.model : patch.model) : moved ? undefined : p.model;
      const c = this.chooseModel(agent, model, patch.effort ?? p.effort);
      p.agent = agent;
      p.model = c.model;
      p.effort = c.effort;
    }
    if (patch.computer !== undefined) {
      const c = String(patch.computer || '');
      if (c && c !== MY_BROWSER_KEY && !/^(local:[\w-]+|remote:[\w-]+|remote:\d+\.\d+\.\d+\.\d+:[\w-]+)$/.test(c)) throw new HttpError(400, 'Unknown computer');
      if (c === MY_BROWSER_KEY && !this.data.settings?.myBrowser) throw new HttpError(400, 'Turn on My browser in Settings → Advanced first');
      if (c) p.computer = c;
      else delete p.computer;
    }
    if (patch.browserSites !== undefined) {
      const sites = [...new Set((Array.isArray(patch.browserSites) ? patch.browserSites : []).map((x) => String(x).trim().toLowerCase()).filter((x) => /^[a-z0-9.-]{1,253}$/.test(x)))];
      if (sites.length) p.browserSites = sites;
      else delete p.browserSites;
    }
    if (patch.mcp !== undefined) p.mcp = this.validMcp(patch.mcp);
    if (patch.images !== undefined) {
      if (patch.images) p.images = true;
      else delete p.images;
    }
    if (patch.madeBy !== undefined) {
      const id = String(patch.madeBy || '');
      if (id && !/^(openai|local:[\w-]+|server:[\w-]+)$/.test(id)) throw new HttpError(400, 'Unknown image maker');
      if (id) p.madeBy = id;
      else delete p.madeBy;
    }
    if (patch.commands !== undefined) {
      if (!COMMAND_MODES.some((c) => c.id === patch.commands)) throw new HttpError(400, 'Unknown command setting');
      p.commands = patch.commands as CommandMode;
    }
    if (patch.allowCommands !== undefined) {
      if (!Array.isArray(patch.allowCommands)) throw new HttpError(400, 'allowCommands is a list of commands');
      const rules = patch.allowCommands.map((r) => String(r).trim().replace(/\s+/g, ' ')).filter(Boolean);
      if (rules.some((r) => r.length > 200 || /[|;&<>`$()\n]/.test(r))) throw new HttpError(400, 'Use the start of one command, like npm test, without pipes or ;');
      p.allowCommands = [...new Set(rules)];
    }
    if (patch.workIn !== undefined) {
      if (patch.workIn !== 'copy' && patch.workIn !== 'folder') throw new HttpError(400, 'Pick copy or folder');
      if (patch.workIn === 'folder') p.workIn = 'folder';
      else delete p.workIn;
    }
    if (patch.setup !== undefined) {
      if (!patch.setup || typeof patch.setup !== 'object') throw new HttpError(400, 'setup is { folder path: command }');
      const next = { ...(p.setup || {}) };
      for (const [k, v] of Object.entries(patch.setup)) {
        if (!p.folders.some((f) => f.path === k)) throw new HttpError(400, 'That folder is not part of this project');
        // null goes back to the app's guess; '' means no setup.
        if (v === null) delete next[k];
        else {
          const cmd = String(v).trim();
          if (cmd.length > 500 || cmd.includes('\n')) throw new HttpError(400, 'Keep the setup command to one line');
          next[k] = cmd;
        }
      }
      if (Object.keys(next).length) p.setup = next;
      else delete p.setup;
    }
    if (patch.copyFiles !== undefined) {
      if (patch.copyFiles === null) delete p.copyFiles;
      else {
        if (!Array.isArray(patch.copyFiles)) throw new HttpError(400, 'copyFiles is a list of paths');
        const list = patch.copyFiles.map((x) => String(x).trim().replace(/^\/+/, '')).filter(Boolean);
        if (list.some((x) => x.split(/[\\/]/).includes('..') || x.length > 200)) throw new HttpError(400, 'Use paths inside the repo, like .env or app/.env.local');
        p.copyFiles = [...new Set(list)];
      }
    }
    if (patch.keepMergedBranches !== undefined) {
      if (patch.keepMergedBranches) p.keepMergedBranches = true;
      else delete p.keepMergedBranches;
    }
    if (patch.workflow !== undefined) {
      const wf = String(patch.workflow || '');
      if (wf && !this.workflows.get(wf)) throw new HttpError(400, 'No such workflow');
      if (wf) p.workflow = wf;
      else delete p.workflow;
    }
    if (patch.hiddenFromSidebar !== undefined) {
      if (patch.hiddenFromSidebar) p.hiddenFromSidebar = true;
      else delete p.hiddenFromSidebar;
    }
    this.store.changed();
    return p;
  }

  private validMcp(ids: unknown): string[] {
    if (!Array.isArray(ids)) throw new HttpError(400, 'mcp is a list of server ids');
    const known = new Set((this.data.mcpServers || []).map((s) => s.id));
    for (const id of ids) if (!known.has(String(id))) throw new HttpError(400, 'Unknown MCP server');
    return [...new Set(ids.map(String))];
  }

  private async describeAll(paths: string[]): Promise<Folder[]> {
    const out: Folder[] = [];
    for (const raw of paths) {
      let f: Folder;
      try {
        f = await describeFolder(raw);
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
      if (!out.some((o) => o.path === f.path)) out.push(f);
    }
    const names = new Set<string>();
    for (const f of out) {
      if (names.has(f.name)) throw new HttpError(400, 'Two folders are both called ' + f.name + '. Rename one of them first.');
      names.add(f.name);
    }
    return out;
  }

  private leadHome(p: Project): string {
    if (p.folders.length) return p.folders[0].path;
    const d = path.join(this.store.dir, 'projects', p.id);
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  // ---------- lead ----------

  sendLead(projectId: string, text: string, attachments?: unknown, opts?: { mode?: 'queue' | 'interrupt'; idempotencyKey?: string }): void {
    const p = this.store.project(projectId);
    const files = this.files.resolve(p.id, attachments);
    if (!text.trim() && !files.length) throw new HttpError(400, 'Type a message first');
    if (this.seenIdempotencyKey(opts?.idempotencyKey)) return;
    this.noticeRepeat(p, text);
    // Direct messages always surface the crew member in the active-chats sidebar.
    if (p.hiddenFromSidebar) delete p.hiddenFromSidebar;
    if (this.leadRunning(p)) {
      if (opts?.mode === 'interrupt') {
        this.interjectLead(p, text, files);
        return;
      }
      this.enqueuePrompt({ projectId: p.id, text, ...attachedTo(files), kind: 'next', ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}) });
      return;
    }
    const msg = this.addMessage({ projectId, role: 'user', text, delivery: 'queued', ...attachedTo(files) });
    this.touch(p, text || files.map((f) => f.name).join(', '));
    this.queueLead(p, async () => {
      // Messages already waiting go first, together with this one, once the project's AI can take them.
      // Its AI is out of plan usage right now: the message waits for the reset, as after a limit error.
      const until = this.usage?.limited(p.agent || 'claude');
      if (until && !this.waitingIn(p.id).length) {
        msg.waiting = true;
        return this.block(p, { agent: p.agent || 'claude', why: 'limit', resetAt: until });
      }
      if (this.waitingIn(p.id).length || !(await this.canRun(p))) {
        msg.waiting = true;
        this.store.changed();
        if (await this.canRun(p)) return this.release(p);
        return this.block(p, { agent: p.agent || 'claude', why: this.offWhy(p) });
      }
      await this.leadTurn(p, text + attachmentNote(files), files, undefined, [msg]);
    });
  }

  /**
   * Learns from repeats: the owner's request is like two or more earlier ones to this crew member in the last 30 days
   * and no skill covers it, so the lead's next turn gets a one-time note to offer saving the way of working as a
   * skill. Each kind of request is pointed out once (Project.skillOffers).
   */
  private noticeRepeat(p: Project, text: string) {
    if (!text.trim()) return;
    const earlier = this.data.messages.filter((m) => m.projectId === p.id && m.role === 'user' && !m.taskId && !m.threadId).map((m) => ({ text: m.text, at: m.at }));
    const { crew, shared } = this.skills.tree(p.id);
    const r = repeatOf(text, earlier, [...crew, ...shared], p.skillOffers);
    if (!r) return;
    p.skillOffers = rememberOffer(p.skillOffers, r.words);
    this.repeatNotes.set(p.id, repeatNote(r));
    this.store.changed();
  }

  // ---------- messages waiting for an AI ----------

  /** Your lead-chat messages kept because the project's AI couldn't take them yet, oldest first. */
  private waitingIn(projectId: string): Message[] {
    return this.data.messages.filter((m) => m.projectId === projectId && !m.taskId && m.role === 'user' && m.waiting);
  }

  /**
   * The project's AI is connected. Without the agents list (tests), everything can run. A check that fails outright
   * counts as not connected, so the message waits with the usual line instead of sitting there with the dots gone.
   */
  private async canRun(p: Project): Promise<boolean> {
    if (!this.agents) return true;
    try {
      return await this.agents.ready(p.agent || 'claude');
    } catch (e) {
      console.error('[can run]', p.id, e);
      return false;
    }
  }

  /**
   * Says in the chat why your message is waiting, with one block per chat: a newer one replaces the old.
   * The chat offers the AIs you have connected, and sends the message by itself once one can take it.
   */
  private block(p: Project, b: AgentBlock) {
    this.data.messages = this.data.messages.filter((m) => !(m.projectId === p.id && !m.taskId && m.blocked));
    const name = AGENTS[b.agent].label;
    // Requests tasks passed on wait with it: the card says so, and each task's 'Passed to …' line shows the wait.
    const held = p.heldHandoffs || [];
    const requests = held.map((h) => ({ taskId: h.taskId, title: h.title }));
    const { requests: _r, ...wait } = b;
    for (const h of held) {
      const line = this.data.messages.find((m) => m.id === h.messageId);
      if (line?.handoff) line.handoff = { ...line.handoff, wait };
    }
    if (requests.length) b = { ...b, requests };
    const what = this.waitingIn(p.id).length ? 'Your message is' : requests.length === 1 ? `The request from "${requests[0].title}" is` : requests.length ? `${requests.length} requests from tasks are` : 'Your message is';
    const text =
      b.why === 'signin'
        ? signInLine(name, this.agents?.lostSignIn(b.agent) === 'key' ? 'key' : 'plan') + ` ${what} saved.`
        : b.why === 'off'
        ? `${name} isn’t connected. ${what} saved and sends once an AI is ready.`
        : b.why === 'error'
        ? b.error || `${name} stopped with an error. ${what} saved — try again or run on another AI.`
        : `${name} hit its usage limit. ${what} saved and sends ${b.resetAt ? `at ${resetLabel(b.resetAt)} by itself, ` : ''}when you pick another AI or try again.`;
    this.addMessage({ projectId: p.id, role: 'system', text, blocked: b });
    // A limit that says when it ends sends by itself then.
    if (b.why === 'limit' && b.resetAt && b.resetAt > Date.now()) {
      const t = setTimeout(() => void this.checkWaiting(), Math.min(b.resetAt - Date.now() + 2000, 2 ** 31 - 1));
      t.unref?.();
    }
    this.store.changed();
  }

  /**
   * Why the project's AI can't take a message right now: its sign-in expired (it was connected, and its sign-in
   * stopped working: the card offers Sign in), or it isn't connected at all.
   */
  private offWhy(p: Project): 'off' | 'signin' {
    return this.agents?.lostSignIn(p.agent || 'claude') ? 'signin' : 'off';
  }

  /**
   * Sends what is waiting in a project, and takes the block away: your messages as one turn, then each request a
   * task passed on as a turn of its own (so its task hears what the lead did). If a turn hits the wall again, the
   * requests still to go wait again with the new block.
   */
  private async release(p: Project) {
    const waiting = this.waitingIn(p.id);
    const held = (p.heldHandoffs || []).splice(0);
    delete p.heldHandoffs;
    this.data.messages = this.data.messages.filter((m) => !(m.projectId === p.id && !m.taskId && m.blocked));
    if (!waiting.length && !held.length) return void this.store.changed();
    if (waiting.length) {
      let files: AttachedFile[] = [];
      for (const m of waiting) {
        m.waiting = false;
        try {
          files = files.concat(this.files.resolve(p.id, m.attachments || []));
        } catch {}
      }
      this.store.changed();
      const text = waiting.map((m) => m.text).filter((t) => t.trim()).join('\n\n');
      await this.leadTurn(p, text + attachmentNote(files), files, undefined, waiting);
    }
    for (let i = 0; i < held.length; i++) {
      const b = this.leadBlocked(p);
      if (b) {
        // The turn before hit the wall again (and kept its own request first): the rest wait behind it.
        p.heldHandoffs = [...(p.heldHandoffs || []), ...held.slice(i)];
        return this.block(p, b);
      }
      const h = held[i];
      this.unwait(h);
      this.store.changed();
      // Work another crew handed over: a turn of its own, as when it first came.
      if (h.talkId) {
        await this.leadTurn(p, h.text, [], undefined, [], h);
        continue;
      }
      const from = this.data.tasks.find((t) => t.id === h.taskId);
      // Its task was deleted since: the lead hears it as news with its next turn.
      if (!from) p.pending.push(h.text);
      else await this.leadTurn(p, h.text, [], from, [], h);
    }
  }

  /** The block card in a project's chat right now, if any. */
  private leadBlocked(p: Project): AgentBlock | undefined {
    return this.data.messages.find((m) => m.projectId === p.id && !m.taskId && m.blocked)?.blocked;
  }

  /** Why the project's AI can't take a turn right now (out of usage, signed out, not connected), or nothing. */
  private async leadCant(p: Project): Promise<AgentBlock | undefined> {
    const agent: AgentId = p.agent || 'claude';
    const until = this.usage?.limited(agent);
    if (until) return { agent, why: 'limit', resetAt: until };
    if (!(await this.canRun(p))) return { agent, why: this.offWhy(p) };
    return undefined;
  }

  /** Keeps a request a task passed on until the lead's AI can take it, with the block card saying why. */
  private holdHandoff(p: Project, h: HeldHandoff, b: AgentBlock) {
    (p.heldHandoffs ||= []).push(h);
    // Work another crew handed over reads as sent (not working) while it waits.
    if (h.talkId) this.setHand(h.talkId, { state: 'sent' });
    this.block(p, b);
  }

  /** The request is going to the lead: its task's 'Passed to …' line stops showing the wait. */
  private unwait(h: HeldHandoff) {
    const line = this.data.messages.find((m) => m.id === h.messageId);
    if (line?.handoff?.wait) {
      const { wait: _w, ...rest } = line.handoff;
      line.handoff = rest;
    }
  }

  /**
   * Sends waiting messages whose project can now run: its AI got connected, you switched it to one that is,
   * or its plan limit ended. Cheap when nothing waits; main calls it when agents change and every few seconds.
   */
  async checkWaiting(): Promise<void> {
    for (const p of this.data.projects) {
      if ((!this.waitingIn(p.id).length && !p.heldHandoffs?.length) || this.leadRunning(p)) continue;
      const b = this.leadBlocked(p);
      const agent = p.agent || 'claude';
      // Requests waiting with no card (an older build, or the card went): say why again instead of sending into the wall.
      const until = this.usage?.limited(agent);
      if (!b && until) {
        this.block(p, { agent, why: 'limit', resetAt: until });
        continue;
      }
      // When the AI reports its limits, trust those (a fresh check can end a limit early); else the time it gave.
      const reported = !!this.usage?.of(agent);
      const heldOnSame =
        !!b &&
        b.agent === agent &&
        (b.why === 'error' || b.why === 'signin' || (b.why === 'limit' && (reported ? !!this.usage!.limited(agent) : !(b.resetAt && b.resetAt <= Date.now()))));
      if (heldOnSame || !(await this.canRun(p))) continue;
      this.queueLead(p, async () => {
        if (this.waitingIn(p.id).length || p.heldHandoffs?.length) await this.release(p);
      });
    }
  }

  /** Try again: sends what is waiting now, or aborts a stalled lead turn and retries. */
  retryWaiting(projectId: string) {
    const p = this.store.project(projectId);
    if (this.leadRunning(p)) {
      this.halt('lead:' + p.id, 'interjected');
      this.queueLead(p, async () => {
        await this.leadTurn(p, 'The previous attempt timed out with no response. Please answer my last message.');
      });
      return;
    }
    this.queueLead(p, async () => {
      if (!(await this.canRun(p))) return this.block(p, { agent: p.agent || 'claude', why: this.offWhy(p) });
      await this.release(p);
    });
  }

  /** Retries a task: answers an error card, or aborts a stalled turn and continues on the same session. */
  retryTask(taskId: string) {
    const t = this.store.task(taskId);
    if (t.question?.kind === 'error') {
      this.answer(t.id, t.question.id, t.question.options[0] || 'Retry');
      return;
    }
    if (this.running(t)) {
      this.halt(t.id, 'interjected');
      t.question = undefined;
      t.status = 'working';
      this.store.changed();
      this.queueTurn(t, () => this.taskTurn(t, 'The previous attempt timed out with no response. Carry on where you stopped.'));
    }
  }

  /** One turn of a lead or a bot. Whatever goes wrong, it never stays looking busy. */
  private async leadTurn(p: Project, text: string, files: AttachedFile[] = [], from?: Task, delivered: Message[] = [], held?: HeldHandoff) {
    try {
      await this.leadTurnInner(p, text, files, from, delivered, held);
    } catch (e) {
      console.error('[lead turn]', p.id, e);
      this.endRunsOf({ projectId: p.id }, 'failed');
      this.aborts.delete('lead:' + p.id);
      p.leadBusy = this.leadTurnQueued(p);
      p.leadStep = '';
      if (this.data.projects.includes(p)) this.addMessage({ projectId: p.id, role: 'system', text: 'It stopped: ' + (e as Error).message });
      this.handoffs.delete(p.id);
      this.crewHands.delete(p.id);
      if (held?.talkId) this.finishHand(held.talkId, undefined, 'it stopped: ' + (e as Error).message);
      this.store.changed();
    }
  }

  private async leadTurnInner(p: Project, text: string, files: AttachedFile[] = [], from?: Task, delivered: Message[] = [], held?: HeldHandoff) {
    // A request a task passed on: what the lead does about it goes back to that task's chat as a line.
    const handoff = from ? { task: from, started: [] as Task[], sentBack: false, replied: false } : undefined;
    // Kept again, as it was, if the lead's AI turns it away (out of usage, signed out).
    const again: HeldHandoff | undefined = held || (from ? { taskId: from.id, title: from.title, text, messageId: this.passedLine(from)?.id || '', at: Date.now() } : undefined);
    if (handoff) this.handoffs.set(p.id, handoff);
    else this.handoffs.delete(p.id);
    // Work another crew handed over (hand_to_crew): the tasks this turn starts for it and what it says go back to them.
    const hand: CrewHandTurn | undefined = held?.talkId ? { talkId: held.talkId, started: [], replies: [] } : undefined;
    if (hand) {
      this.crewHands.set(p.id, hand);
      this.setHand(hand.talkId, { state: 'working' });
    } else this.crewHands.delete(p.id);
    for (const m of delivered) m.delivery = 'read';
    p.leadBusy = true;
    p.leadStep = '';
    this.store.changed();
    const updates = p.pending.splice(0);
    // The owner's request repeats earlier ones (noticeRepeat): told once, after their words.
    const repeat = this.repeatNotes.get(p.id);
    this.repeatNotes.delete(p.id);
    const prompt = (updates.length ? '[updates]\n' + updates.map((u) => '- ' + u).join('\n') + '\n\n' + text : text) + (repeat ? '\n\n' + repeat : '');
    const computer = await this.computerFor(p).then((c) => c && this.browserGate(p, null, c)).catch(() => null);
    const abort = new AbortController();
    this.aborts.set('lead:' + p.id, abort);
    // Its words show live in its own chat (M06). Side turns (a crew member answering another) have no live key.
    this.liveKeyOf.set(abort.signal, 'lead:' + p.id);
    // What was there before the turn, so it alone is looked at when it ends (quietIfOnlyStarted). Not by time: the last
    // turn's reply can land in the same millisecond as this one starts, and would be taken for part of it.
    const before = this.turnBaseline(p);
    const run = this.startRun({ projectId: p.id });
    const notes = new TurnNotes();
    let answer = undefined as Message | undefined;
    const agent: AgentId = p.agent || 'claude';
    const switched = !!p.leadSessionId && (p.leadSessionAgent || 'claude') !== agent;
    // Its session nears the size it is kept under and its AI doesn't summarise for the app: a new one from a recap.
    const trim = !switched && !!p.leadSessionId && needsTrim(agent, 'lead', p.leadContext, p.leadModelWindow);
    if (trim) delete p.leadContext;
    const by = this.stampOf(agent, p.model, p.effort);
    run.run.by = by;
    const choices = await this.taskChoices();
    const system = leadSystem(p, this.memory.prompt(p.id), this.workflows.get(p.workflow), choices) + this.skills.prompt(p.id) + this.dataStores.promptLines(p.id) + (computer ? computerRules(computer.label, 'lead', computer) : '') + this.imageRules(p) + crewRules(p, this.data.projects);
    const req: TurnRequest = {
      role: 'lead',
      agent,
      agentKey: await this.agents?.key(agent),
      prompt: switched || trim ? this.recap(p.id, undefined, agent, trim ? 'trim' : 'switch') + prompt : prompt,
      attachments: files,
      sessionId: switched || trim ? undefined : p.leadSessionId,
      rulesSent: p.leadSessionRules,
      cwd: this.leadHome(p),
      extraDirs: [...p.folders.slice(1).map((f) => f.path), ...this.uploadsDir(p.id)],
      model: p.model,
      effort: p.effort,
      system,
      tools: [...this.leadTools(p, choices, handoff ? undefined : delivered[delivered.length - 1]?.id), this.askCrewTool(p, {}), this.handToCrewTool(p, {}), this.artifactTool(p, { projectId: p.id }, () => [this.leadHome(p), ...p.folders.map((f) => f.path), this.files.dirOf(p.id)], false), ...this.imageTools(p, { projectId: p.id }, [this.leadHome(p), ...p.folders.map((f) => f.path)]), run.tool(), ...(computer && !computer.egoTools ? computerTools(computer, this.leadHome(p), [this.leadHome(p), ...p.folders.map((f) => f.path), this.files.dirOf(p.id)]).filter((x) => LEAD_COMPUTER_TOOLS.includes(x.name)) : [])],
      disallowedTools: [],
      mcpServers: (await this.mcp?.configsFor(p, 'lead')) || {},
      apiKey: await this.secrets.get('claude'),
      canUseTool: async (name, input) => {
        const priv = toolHit(name, input || {}, this.leadPrivacyScope(p));
        if (priv) return { allow: false, message: privacyRefusal(priv) + ' If the owner asked for it, start a task: it asks them first.' };
        if (READ_TOOLS.includes(name)) return { allow: true };
        const m = this.mcp?.ruleFor(p, 'lead', name);
        if (m) {
          if (m.rule === 'allow') return { allow: true };
          if (m.rule === 'block') return { allow: false, message: `${m.tool} is blocked in Settings.` };
          return { allow: false, message: `${m.tool} needs the owner's OK each time, and the lead cannot ask. Start a task for it.` };
        }
        return { allow: false, message: 'The lead does not edit files or run commands. Start a task for that.' };
      },
      onText: (t) => {
        answer = this.addMessage({ projectId: p.id, role: 'assistant', text: t, by, ...(handoff ? { fromTask: { id: handoff.task.id, title: handoff.task.title } } : {}) });
        if (handoff) handoff.replied = true;
        hand?.replies.push(answer);
        notes.text(answer);
        // The sidebar line waits for the answer: until a step or the turn's end, this may still be a progress note.
        if (canBeNote(t)) p.lastActivity = Date.now();
        else this.touch(p, t);
        p.leadStep = '';
      },
      onStep: (s, tool, id) => {
        const marked = notes.step(tool);
        if (answer?.progress) answer = undefined;
        p.leadStep = s;
        this.keepRunLast(run);
        this.hinted(run, { projectId: p.id }, marked, () => run.step(s, tool, id));
      },
      onToolResult: (id, failed) => this.hinted(run, { projectId: p.id }, [], () => run.toolResult(id, failed)),
      onThinking: (s) => {
        this.keepRunLast(run);
        this.hinted(run, { projectId: p.id }, [], () => run.thinking(s));
      },
      onTokens: (sessionId, total) => {
        const used = turnUse(p.leadSessionTokens, sessionId, total);
        run.run.tokens = addUse(run.run.tokens, used);
        p.leadTokens = addUse(p.leadTokens, used);
        this.usageLog.add(Date.now(), agent, p.id, undefined, used);
        p.leadSessionTokens = sessionId ? { ...total, sessionId } : undefined;
        this.store.changed();
      },
      onContext: (n) => (p.leadContext = n),
      onWindow: (n) => (p.leadModelWindow = n),
      signal: abort.signal,
    };
    if (trim) req.onStep(TRIMMED, 'Compact');
    const res = await this.runEngine({ projectId: p.id }, req);
    const halted = this.halted.get('lead:' + p.id);
    this.endRun(run, halted === 'stopped' || halted === 'interjected' ? 'stopped' : res.error ? 'failed' : undefined);
    if (!halted && !res.error) this.quietIfOnlyStarted(p, before);
    if (answer && !answer.progress) this.touch(p, answer.text);
    this.aborts.delete('lead:' + p.id);
    p.leadSessionRules = rulesAfter(res, { sessionId: p.leadSessionId, rules: p.leadSessionRules }, system);
    if (res.sessionId) {
      p.leadSessionId = res.sessionId;
      p.leadSessionAgent = agent;
    }
    this.halted.delete('lead:' + p.id);
    // Its sign-in expired (or its key was refused): never a limit or a network error, and never retried by itself.
    const signIn = !!res.error && !halted && (res.signIn || isSignInError(res.error));
    if (signIn) this.agents?.signInFailed(agent);
    else if (!res.error && !halted) this.agents?.signInWorked(agent);
    const limit = res.error && !halted && !signIn ? planLimit(res.error) : null;
    this.handoffs.delete(p.id);
    this.crewHands.delete(p.id);
    if (handoff && !limit && !signIn) this.handoffDone(p, handoff);
    if (hand && !limit && !signIn) this.handTurnDone(hand, halted ? 'it was stopped' : res.error);
    if ((handoff || hand) && signIn && again) {
      // The request waits until you've signed in again (Try again) or run the lead on another AI.
      this.holdHandoff(p, again, { agent, why: 'signin' });
    } else if ((handoff || hand) && limit && again) {
      // Out of plan usage before it could act: the request waits and goes by itself at the reset, or on another AI.
      this.holdHandoff(p, again, { agent, why: 'limit', resetAt: limit.resetAt || this.usage?.limited(agent) });
    } else if (halted === 'stopped') {
      this.pauseQueued(p.id, undefined);
      this.addMessage({ projectId: p.id, role: 'system', text: 'Stopped.' });
    } else if (halted === 'interjected') {
      this.addMessage({ projectId: p.id, role: 'system', text: 'Interjected mid-turn.' });
    } else if (signIn) {
      // Sign-in expired: your message waits, and the card offers Sign in, then Try again (never sent by itself).
      const last = [...this.data.messages].reverse().find((m) => m.projectId === p.id && !m.taskId && m.role === 'user');
      if (last) {
        last.waiting = true;
        last.delivery = 'queued';
      }
      this.block(p, { agent, why: 'signin' });
    } else if (limit) {
      // Out of plan usage: your message waits, and the chat offers your other AIs.
      const last = [...this.data.messages].reverse().find((m) => m.projectId === p.id && !m.taskId && m.role === 'user');
      if (last) {
        last.waiting = true;
        last.delivery = 'queued';
      }
      this.block(p, { agent, why: 'limit', resetAt: limit.resetAt || this.usage?.limited(agent) });
    } else if (res.error && !halted) {
      // Turn failed: keep the message so Try again or switching to another AI resends it cleanly.
      const last = [...this.data.messages].reverse().find((m) => m.projectId === p.id && !m.taskId && m.role === 'user');
      if (last && !handoff && !hand) {
        last.waiting = true;
        last.delivery = 'queued';
        this.block(p, { agent, why: 'error', error: res.error });
      } else {
        this.addMessage({ projectId: p.id, role: 'system', text: res.error });
      }
    } else if (!halted) {
      // Turn ended normally: drain any non-paused 'next' queued follow-ups as one combined turn.
      this.drainLeadQueue(p);
    }
    p.leadBusy = this.leadTurnQueued(p);
    p.leadStep = '';
    this.store.changed();
  }

  /** The ids of a lead's chat and tasks as a turn starts (quietIfOnlyStarted). */
  private turnBaseline(p: Project): { messages: Set<string>; tasks: Set<string> } {
    const messages = new Set<string>();
    for (const m of this.data.messages) if (m.projectId === p.id && !m.taskId && !m.threadId) messages.add(m.id);
    const tasks = new Set<string>();
    for (const t of this.data.tasks) if (t.projectId === p.id) tasks.add(t.id);
    return { messages, tasks };
  }

  /**
   * A lead turn that only started tasks under your message adds nothing to its chat: the task cards there say it
   * all, so its "Worked for …" row and its "I started a task …" line go quiet (quietTurn).
   */
  private quietIfOnlyStarted(p: Project, before: { messages: Set<string>; tasks: Set<string> }) {
    const started = this.data.tasks.filter((t) => t.projectId === p.id && !before.tasks.has(t.id));
    if (!started.length) return;
    const turn = this.data.messages.filter((m) => m.projectId === p.id && !m.taskId && !m.threadId && m.role !== 'user' && !before.messages.has(m.id));
    if (!quietTurn(turn, started)) return;
    for (const m of turn) if (m.role === 'run' || m.role === 'assistant') m.quiet = true;
  }

  /**
   * The lead sent a task a message: a tagged card in its chat, so you can find the task (it hangs under from, your
   * message the turn answers). Once per task and message; none for a task this turn started under that message.
   */
  private sentCard(p: Project, t: Task, how: CardSent, from?: string) {
    if (t.threadId || (from && t.fromMessageId === from)) return;
    const chat = this.data.messages.filter((m) => m.projectId === p.id && !m.taskId && !m.threadId && !m.groupId);
    // Under your message: one per task. With no message of yours (a hand-off): not twice in a row.
    const same = from ? chat.some((m) => m.cardSent && m.cardTaskId === t.id && m.cardFrom === from) : (() => { const last = chat[chat.length - 1]; return !!last?.cardSent && last.cardTaskId === t.id; })();
    if (same) return;
    this.addMessage({ projectId: p.id, role: 'card', text: '', cardTaskId: t.id, cardSent: how, ...(from ? { cardFrom: from } : {}) });
  }

  /** from: your message this turn answers, so a task it starts hangs under it in the chat as a thread. */
  private leadTools(p: Project, choices: TaskAgentChoice[], from?: string): ToolSpec[] {
    return [
      {
        name: 'start_task',
        description: 'Start a task: a separate session in its own git worktrees that works on one job until it is ready for review. Returns the task id.',
        shape: {
          title: z.string().describe('Short title in sentence case, under 60 characters'),
          brief: z.string().describe('Everything the task needs to know. It cannot see this chat.'),
          folders: z.array(z.string()).optional().describe('Names of the folders the task works in. Empty means all.'),
          agent: z.enum(AGENT_IDS as [AgentId, ...AgentId[]]).optional().describe('Which AI runs the task: claude, codex (ChatGPT), grok or gemini. Empty uses the AI of the model you name, or the project default.'),
          model: z.string().optional().describe(`The exact model id the owner asked for. ${taskModelChoices(choices)}. Empty uses the project default (or the AI's first model when you name another AI). Never swap in another model.`),
          effort: z.string().optional().describe('low, medium, high, xhigh or max. Empty uses the project default.'),
          type: z.enum(BRANCH_TYPES).optional().describe('What kind of change, for the branch name: feature (new behaviour), fix (a bug), chore, docs, refactor or test. Empty guesses from the title.'),
          inPlace: z.boolean().optional().describe("Only when the owner asks for this task to work straight in their folder instead of its own copy. Leave out otherwise."),
          memory: z.array(z.string()).optional().describe('Paths of the memory files the task needs, from the memory index, like design/rules.md (shared:path for a shared one). They load in full into its prompt.'),
        },
        run: async (a) => {
          const pick = this.taskModel(p, choices, a.agent, a.model);
          const att = this.memory.attach(p.id, a.memory);
          const h = this.handoffs.get(p.id);
          const t = await this.startTask(p, { ...a, ...pick, memory: att.ok, ...(h ? { handedFrom: h.task.id } : from ? { fromMessageId: from } : {}) });
          const asked = a.effort ? ALL_EFFORTS.find((e) => e.id === a.effort || e.label.toLowerCase() === String(a.effort).toLowerCase())?.id : undefined;
          const effortNote = asked && asked !== t.effort ? ` ${modelName(t.agent, t.model, this.modelsFor(t.agent || 'claude'))} doesn't offer ${effortLabel(asked as Effort)}, so it runs at ${effortLabel(t.effort)}: say so.` : '';
          h?.started.push(t);
          this.handTask(p, t);
          return `Started "${t.title}" (${t.id}) on ${(t.agent || 'claude') === 'claude' ? '' : AGENTS[t.agent!].label + ' '}${modelName(t.agent, t.model, this.modelsFor(t.agent || 'claude'))}, ${effortLabel(t.effort)}.${att.ok.length ? ` Memory attached: ${att.ok.join(', ')}.` : ''}${att.missing.length ? ` Not in memory, left out: ${att.missing.join(', ')}.` : ''}${effortNote}`;
        },
      },
      {
        name: 'list_tasks',
        description: 'List the tasks of this project with their status.',
        shape: {},
        run: async () => this.tasksOf(p.id).map((t) => `${t.id} · ${t.title} · ${STATUS_LABEL[t.status]} · ${t.line}`).join('\n') || 'No tasks yet.',
      },
      {
        name: 'message_task',
        description: "Send a message to a task, for example the owner's answer to its question or more work on what it did. A Resolved task reopens and carries on with its whole history.",
        shape: { task_id: z.string(), text: z.string() },
        run: async (a) => {
          const t = this.store.task(a.task_id);
          if (t.projectId !== p.id) throw new Error('That task belongs to another project');
          const was = t.status;
          const h = this.handoffs.get(p.id);
          if (h?.task.id === t.id) h.sentBack = true;
          // Work another crew handed over, sent on to a task it has: that task's summary goes back to them.
          this.handTask(p, t);
          // Signed with the crew member's name, as the Mac shows it (older saved ones say "From the lead").
          this.sendTask(t.id, a.text, 'From ' + p.name);
          // Sent back to the task that passed the request on: you're in that task, so the lead chat needs no card.
          if (h?.task.id !== t.id) this.sentCard(p, t, was === 'done' ? 'reopened' : 'sent', from);
          return was === 'done'
            ? `Sent. "${t.title}" was Resolved, so it reopened and picks up where it left off. Its card shows in the chat; name it by its title when you tell the owner.`
            : 'Sent.';
        },
      },
      {
        name: 'close_task',
        description: 'Close one of this project\'s tasks without merging: it becomes Resolved and stops if it is working. Its branch stays. Only when the owner asks to drop or close it.',
        shape: { task_id: z.string(), reason: z.string().describe('A few words on why, in the owner\'s terms, like "Not needed any more"') },
        run: async (a) => this.closeTask(a.task_id, a.reason, p.id),
      },
      ...this.memoryTools(p),
      ...this.skillTools(p),
      this.formTool({ projectId: p.id }),
      this.schedulePromptTool(p.id),
      ...this.routineTools(p),
      ...this.dataTools(p),
      ...this.lifeTools(p),
      {
        name: 'open_task_pr',
        description: "Open a pull request for one of this project's tasks: saves its work, pushes its branch and opens a pull request per repo it changed, the same as the Open pull request button on the Review screen. Only when the owner asks. Returns the links. When the task's agent wrote no description, " + PR_TEXT_RULE[0].toLowerCase() + PR_TEXT_RULE.slice(1),
        shape: { task_id: z.string(), ...PR_SHAPE },
        run: async (a) => {
          const t = this.store.task(a.task_id);
          if (t.projectId !== p.id) throw new Error('That task belongs to another project');
          if (!t.worktrees.length) return 'That task has no repo, so there is nothing to open a pull request for.';
          const text = prTextOf(a);
          const gap = this.prTextMissing(t, text);
          if (gap) return gap + ' Write it from the task\'s brief and summary.';
          try {
            return prWords(await this.prLinks(t.id, text));
          } catch (e) {
            return 'Could not open a pull request: ' + (e as Error).message;
          }
        },
      },
      {
        name: 'merge_task',
        description: "Merge one of this project's tasks when the owner asks: merges its pull requests on GitHub or Bitbucket (opening them first if it has none yet), and merges repos without a remote into the owner's folder, like the Merge here button. Pass when='checks_pass' to arm auto-merge when CI passes instead of merging immediately. Returns what happened. When it has to open a pull request and the task's agent wrote no description, " + PR_TEXT_RULE[0].toLowerCase() + PR_TEXT_RULE.slice(1),
        shape: {
          task_id: z.string(),
          method: z.enum(MERGE_METHODS).optional().describe('How to merge pull requests: squash (default), merge or rebase. Use what the owner asks for.'),
          when: z.enum(['now', 'checks_pass']).optional().describe('Use checks_pass when the owner asks to merge once CI checks pass (auto-merge).'),
          ...PR_SHAPE,
        },
        run: async (a) => {
          const t = this.store.task(a.task_id);
          if (t.projectId !== p.id) throw new Error('That task belongs to another project');
          const text = prTextOf(a);
          const gap = this.prTextMissing(t, text);
          if (gap) return gap + ' Write it from the task\'s brief and summary.';
          if (text) t.prText = text;
          if (a.when === 'checks_pass') return this.armTaskAutoMerge(t, a.method || 'squash');
          return this.mergeTask(t, a.method || 'squash', this.running(t));
        },
      },
      {
        name: 'list_prs',
        description: 'List the pull requests of this project and their state.',
        shape: {},
        run: async () => prLines(this.data.prs.filter((r) => r.projectId === p.id)),
      },
      {
        name: 'set_job',
        description: "Save your job: what you do for the owner, in one or two plain sentences in their words. Call this right away as soon as the owner tells you what they want (or asks to change it); don't make them confirm a job description first. It shows in your Details and is sent to you every turn.",
        shape: { job: z.string().describe('One or two plain sentences, like "Keep the books for Surfers: sort expenses each month and chase missing receipts."') },
        run: async (a) => {
          const job = String(a.job || '').trim();
          if (!job) throw new Error('Say the job in a sentence or two.');
          p.job = job.slice(0, 2000);
          this.store.changed();
          return 'Saved as your job.';
        },
      },
      this.accessTool(p),
    ];
  }

  // ---------- asking the owner for folders, apps, a computer or images ----------

  /** ask_access: a card in the bot's chat with one button. The owner's answer comes back as the bot's next turn. */
  private accessTool(p: Project): ToolSpec {
    return {
      name: 'ask_access',
      description: "Ask the owner for something your work needs and you don't have: one of their folders, an app (Google Sheets, Figma, Gmail…), a sandbox computer, or making images. Shows a card with one button in your chat; end your turn after. Their answer arrives as your next message.",
      shape: {
        kind: z.enum(['folder', 'app', 'computer', 'images']),
        why: z.string().describe('Why you need it, in one short line the owner reads on the card, like "To read your receipts and save the November report."'),
        app: z.string().optional().describe('For kind app: the app, like "Google Sheets"'),
        path: z.string().optional().describe('For kind folder: the folder, if the owner named one, like ' + (isWin ? 'C:\\Users\\you\\Documents\\Finance' : '~/Documents/Finance')),
      },
      run: async (a) => {
        const kind = a.kind as AccessKind;
        if (kind === 'app' && !String(a.app || '').trim()) throw new Error('Name the app, like "Google Sheets".');
        if (kind === 'computer' && p.computer) return 'You already have a sandbox computer. Use it.';
        if (kind === 'images' && p.images) return 'You can already make images. Use make_image.';
        const open = this.data.messages.find((m) => m.projectId === p.id && !m.taskId && m.role === 'access' && m.access?.status === 'open' && m.access.kind === kind && (m.access.app || '') === (a.app || ''));
        if (open) return 'That card is already waiting for the owner. End your turn.';
        this.addMessage({
          projectId: p.id,
          role: 'access',
          text: String(a.why || '').trim(),
          access: { kind, why: String(a.why || '').trim().slice(0, 300), ...(a.app ? { app: String(a.app).trim().slice(0, 60) } : {}), ...(a.path ? { path: String(a.path).trim() } : {}), status: 'open' },
        });
        this.store.changed();
        return 'The card is in the chat. End your turn with one short line; the owner\'s answer arrives as your next message.';
      },
    };
  }

  /**
   * The owner answered an access card: gives the bot what it asked for (a folder, an app from Settings, a computer,
   * images), or says not now, then tells the bot in a turn of its own so it carries on.
   */
  async answerAccess(messageId: string, body: { give?: boolean; path?: string; canChange?: boolean; mcp?: string; computer?: string }): Promise<Message> {
    const m = this.data.messages.find((x) => x.id === messageId && x.role === 'access');
    if (!m?.access) throw new HttpError(404, 'No such card');
    if (m.access.status !== 'open') throw new HttpError(409, 'Already answered');
    const p = this.store.project(m.projectId);
    const a = m.access;
    let given = '';
    if (body.give === false) {
      a.status = 'declined';
    } else if (a.kind === 'folder') {
      const raw = String(body.path || '').trim();
      if (!raw) throw new HttpError(400, 'Choose a folder');
      const [f] = await this.describeAll([raw]);
      const existing = p.folders.find((x) => x.path === f.path);
      const folder = existing || f;
      if (!folder.isGit && body.canChange) folder.canChange = true;
      if (!existing) {
        if (p.folders.some((x) => x.name === folder.name)) throw new HttpError(400, 'It already has a folder called ' + folder.name + '. Rename one of them first.');
        p.folders.push(folder);
      }
      given = folder.name + (folder.isGit ? ' (a repo: each task gets its own copy)' : folder.canChange ? ' (can change files)' : ' (read only)');
    } else if (a.kind === 'app') {
      const id = String(body.mcp || '');
      p.mcp = this.validMcp([...new Set([...(p.mcp || []), id])]);
      given = (this.data.mcpServers || []).find((x) => x.id === id)?.name || a.app || 'the app';
    } else if (a.kind === 'computer') {
      await this.updateProject(p.id, { computer: String(body.computer || '') });
      if (!p.computer) throw new HttpError(400, 'Pick a computer');
      const target = await this.computerFor(p).catch(() => null);
      given = target?.label || 'a sandbox computer';
    } else {
      p.images = true;
      given = 'making images';
    }
    if (a.status === 'open') {
      a.status = 'given';
      a.given = given;
    }
    this.store.changed();
    const what = a.kind === 'app' ? a.app || 'an app' : a.kind === 'folder' ? 'a folder' : a.kind === 'computer' ? 'a sandbox computer' : 'making images';
    const text = a.status === 'given' ? `[access] The owner gave you ${given}. Carry on with what they asked.` : `[access] The owner said not now to ${what}. Carry on without it if you can, or say in one line what you can't do without it.`;
    this.queueLead(p, async () => {
      if (!this.data.projects.includes(p)) return;
      await this.leadTurn(p, text);
    });
    return m;
  }

  // ---------- requests tasks pass to the lead ----------

  /**
   * hand_to_lead: the owner asked a task for something outside its brief or folders. The task's chat gets a quiet
   * line, and the lead (or bot) gets a turn of its own with the request, the way [updates] reach it. The task carries on.
   */
  handToLead(t: Task, request: string, context?: string): string {
    const p = this.store.project(t.projectId);
    const req = request.replace(/\s+/g, ' ').trim();
    if (!req) throw new Error('Say what the owner asked for in request.');
    // Started by the lead for a request another task passed on: passing it straight back would go round in circles.
    const fromCrew = (text: string) => /^From the lead:/.test(text) || text.startsWith(`From ${p.name}: `);
    if (t.handedFrom && !this.data.messages.some((m) => m.taskId === t.id && m.role === 'user' && !fromCrew(m.text)))
      return 'Not passed on: the lead started this task for exactly this kind of request, passed on by another task. Do it here with the folders you have, or ask the owner with ask_user if you are blocked.';
    const note = (context || '').replace(/\s+/g, ' ').trim();
    const who = p.name;
    const line = this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: `Passed to ${who}: ${clip(req, 120)}`, handoff: { kind: 'passed' } });
    this.store.changed();
    const text = handoffMessage(t, req, note);
    const held: HeldHandoff = { taskId: t.id, title: t.title, text, messageId: line.id, at: Date.now() };
    this.queue('lead:' + p.id, async () => {
      if (!this.data.projects.includes(p)) return;
      // Its AI can't take turns now (out of usage, signed out): the request waits with a card in both chats, and goes
      // by itself when it can, or as soon as the owner runs the lead on another AI.
      const b = await this.leadCant(p);
      if (b) return this.holdHandoff(p, held, b);
      // Others still wait from before (their AI just came back): this one goes after them, in order.
      if (p.heldHandoffs?.length) {
        p.heldHandoffs.push(held);
        return this.release(p);
      }
      await this.leadTurn(p, text, [], t, [], held);
    });
    const agent: AgentId = p.agent || 'claude';
    const until = this.usage?.limited(agent);
    const lost = !until && this.agents?.lostSignIn(agent);
    const wall = until ? `${AGENTS[agent].label}, the AI ${who} runs on, is out of usage until ${resetLabel(until)}` : lost ? `the ${AGENTS[agent].label} sign-in ${who} runs on expired` : '';
    if (wall)
      return `Passed to ${who}, but ${wall}, so the request waits and goes by itself ${until ? 'then' : 'once the owner signs in again'}. The owner sees a card in this chat to run ${who} on another AI now. Tell the owner that in one line, then carry on with your own work, or finish if you have none. Don't pass it on again.`;
    return `Passed to ${who}. Tell the owner in one line that you passed it on, then carry on with your own work, or finish if you have none.`;
  }

  /** The task's latest 'Passed to …' line. */
  private passedLine(t: Task): Message | undefined {
    for (let i = this.data.messages.length - 1; i >= 0; i--) {
      const m = this.data.messages[i];
      if (m.taskId === t.id && m.handoff?.kind === 'passed') return m;
    }
    return undefined;
  }

  /** After the lead's turn on a hand-off: a line in the task's chat on what it did. Sent back with message_task, that message says it. */
  private handoffDone(p: Project, h: HandoffTurn) {
    const t = h.task;
    if (!this.data.tasks.includes(t)) return;
    const who = p.name;
    for (const n of h.started) this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: `${who} started "${n.title}"`, handoff: { kind: 'started', taskId: n.id } });
    if (!h.started.length && !h.sentBack && h.replied) this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: `${who} replied`, handoff: { kind: 'replied' } });
  }

  // ---------- tasks ----------

  /**
   * The AI and model start_task runs a task on, from what the lead asked for. Nothing asked: the project default.
   * Anything asked is matched strictly and its AI must be able to take the task now; otherwise this throws, so the
   * lead tells the owner instead of the task quietly starting on another model.
   */
  private taskModel(p: Project, choices: TaskAgentChoice[], agentIn?: string, modelIn?: string): { agent: AgentId; model?: string } {
    const own: AgentId = p.agent || 'claude';
    const named = agentIn ? (isAgent(agentIn) ? agentIn : undefined) : undefined;
    if (agentIn && !named) throw new Error(`No task started: "${agentIn}" isn't an AI the app knows. Use one of: ${AGENT_IDS.join(', ')}.`);
    const lists = Object.fromEntries(choices.map((c) => [c.agent, c.models])) as Partial<Record<AgentId, AgentModel[]>>;
    const wanted = (modelIn || '').trim();
    let pick: { agent: AgentId; model?: string };
    if (!wanted) pick = { agent: named || own, ...(named && named !== own ? { model: defaultModel(lists[named] || [])?.id ?? '' } : {}) };
    else {
      const found = findModel(wanted, lists, named);
      if (!found) throw new Error(`No task started: "${wanted}" isn't a model ${named ? AGENTS[named].label + ' offers' : 'any connected AI offers'}. The models: ${taskModelChoices(choices)}. Ask the owner which one they mean, or pick the closest match only if it's clearly the same model.`);
      pick = found;
    }
    const off = choices.find((c) => c.agent === pick.agent)?.off;
    if (off) throw new Error(`No task started: ${AGENTS[pick.agent].label} can't take it (${off}). Tell the owner in one line, and that they can connect it in Settings > AI, or name another model.`);
    return pick;
  }

  /**
   * Reply in thread / Move to a thread, from your message (or a bot reply, which moves the message it answered) in a
   * bot's chat: starts a task on it that hangs under that message, like a group thread. A message that already has a
   * thread opens that one instead. The lead hears about it on its next turn.
   */
  async threadFrom(messageId: string): Promise<Task> {
    const m = this.data.messages.find((x) => x.id === messageId);
    if (!m || m.taskId || m.groupId) throw new Error('That message is not in a bot chat');
    const p = this.store.project(m.projectId);
    const msgs = this.data.messages.filter((x) => x.projectId === p.id && !x.taskId && !x.groupId);
    const from = askedBy(msgs, m.id);
    if (!from) throw new Error('No message of yours to start a thread on');
    const had = botThreads(msgs, this.tasksOf(p.id)).under.get(from.id);
    if (had?.length) return had[had.length - 1];
    const t = await this.startTask(p, { title: threadTitle(from.text || (from.attachments || []).map((a) => a.name).join(', ')), brief: threadBrief(msgs, from), fromMessageId: from.id });
    p.pending.push(`The owner moved their message "${threadTitle(from.text)}" into a thread: task "${t.title}" (${t.id}) works on it now. Don't start another task for it.`);
    this.store.changed();
    return t;
  }

  async startTask(p: Project, spec: { title: string; brief: string; folders?: string[]; agent?: string; model?: string; effort?: string; type?: string; inPlace?: boolean; memory?: string[]; handedFrom?: string; routineId?: string; readOnly?: boolean; threadId?: string; planItemId?: string; fromMessageId?: string }): Promise<Task> {
    const id = newId('t');
    const title = (spec.title || 'Untitled task').trim().slice(0, 80);
    const wanted = (spec.folders || []).map((s) => s.toLowerCase());
    const chosen = wanted.length ? p.folders.filter((f) => wanted.includes(f.name.toLowerCase()) || wanted.includes(f.path.toLowerCase())) : p.folders;
    const repos = chosen.filter((c) => c.isGit);
    const inPlace = repos.length > 0 && (spec.inPlace === true || (p.workIn === 'folder' && spec.inPlace !== false));
    const type = asBranchType(spec.type) || guessType(title);
    const branch = inPlace ? '' : await this.freeBranch(type, title, repos.map((r) => r.path));
    const agent: AgentId = isAgent(spec.agent) ? spec.agent : p.agent || 'claude';
    const pick = this.chooseModel(agent, spec.model || (agent === (p.agent || 'claude') ? p.model : undefined), spec.effort || p.effort);
    const t: Task = {
      id,
      projectId: p.id,
      title,
      brief: spec.brief || title,
      agent,
      model: pick.model,
      effort: pick.effort,
      status: 'working',
      busy: false,
      line: 'Starting',
      steps: [],
      branch,
      dir: path.join(this.store.dir, 'worktrees', p.id, id),
      folders: chosen.map((f) => f.path),
      worktrees: [],
      allowShell: false,
      createdAt: Date.now(),
      seenAt: Date.now(),
      updatedAt: Date.now(),
      ...(inPlace ? { inPlace: true } : {}),
      ...(spec.memory?.length ? { memory: spec.memory } : {}),
      ...(spec.handedFrom ? { handedFrom: spec.handedFrom } : {}),
      ...(spec.routineId ? { routineId: spec.routineId } : {}),
      ...(spec.readOnly ? { readOnly: true } : {}),
      ...(spec.threadId ? { threadId: spec.threadId } : {}),
      ...(spec.planItemId ? { planItemId: spec.planItemId } : {}),
      ...(spec.fromMessageId ? { fromMessageId: spec.fromMessageId } : {}),
    };
    const wf = this.workflows.forTask(p.workflow);
    if (wf) {
      t.workflow = wf;
      t.line = stepLabel(wf, wf.steps[0]);
    }
    this.data.tasks.push(t);
    // A group thread's task stays hidden: its work shows in the thread, not in the bot's own chat.
    if (!spec.threadId) this.addMessage({ projectId: p.id, role: 'card', text: '', cardTaskId: t.id });
    fs.mkdirSync(t.dir, { recursive: true });
    // Its copy is being made: working, with no turn yet (checkIdle leaves it alone).
    this.starting.add(t.id);
    try {
      return await this.startCopies(t, p, repos, inPlace, branch);
    } finally {
      this.starting.delete(t.id);
    }
  }

  private starting = new Set<string>();

  private async startCopies(t: Task, p: Project, repos: Project['folders'], inPlace: boolean, branch: string): Promise<Task> {
    try {
      for (const f of repos) {
        if (inPlace) {
          const st = await folderState(f.path);
          const baseCommit = (await git(f.path, ['rev-parse', 'HEAD'])).trim();
          t.worktrees.push({ folderPath: f.path, folderName: f.name, path: f.path, baseBranch: st.branch, baseCommit, merged: false, inPlace: true });
          const link = path.join(t.dir, f.name);
          if (!fs.existsSync(link)) linkDir(f.path, link);
          continue;
        }
        await ensureExcluded(f.path);
        const dest = copyPath(f.path, branch);
        const leftOut = await uncommittedTop(f.path);
        const base = await addWorktree(f.path, dest, branch);
        t.worktrees.push({ folderPath: f.path, folderName: f.name, path: dest, ...base, merged: false, branch, ...(leftOut.length ? { leftOut } : {}) });
        // The task's folder keeps one entry per repo, pointing at its copy, so the agent sees them side by side.
        const link = path.join(t.dir, f.name);
        if (!fs.existsSync(link)) linkDir(dest, link);
      }
    } catch (e) {
      this.setQuestion(t, { kind: 'error', text: 'Could not make its own copy: ' + (e as Error).message, options: [] });
      this.store.changed();
      return t;
    }
    if (inPlace) {
      const ahead = this.inPlaceAhead(t);
      if (ahead) {
        t.waitingFor = ahead.id;
        t.line = `Waiting for "${ahead.title}" to finish in your folder.`;
        this.store.changed();
        return t;
      }
    }
    this.store.changed();
    this.queueTurn(t, async () => {
      await this.prepareCopies(t);
      await this.taskTurn(t, t.brief);
    });
    return t;
  }

  /** type/slug for a new task, free in every repo it will work in and among open tasks. */
  private async freeBranch(type: Parameters<typeof pickBranch>[0], title: string, repos: string[]): Promise<string> {
    const taken = new Set(this.data.tasks.filter((x) => x.branch).map((x) => x.branch));
    for (const r of repos) {
      for (const line of (await git(r, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']).catch(() => '')).split('\n')) if (line) taken.add(line);
    }
    return pickBranch(type, title, (n) => taken.has(n) || [...taken].some((x) => x.startsWith(n + '/')));
  }

  /** Another task working straight in one of the same folders that hasn't finished, so this one waits. */
  private inPlaceAhead(t: Task): Task | undefined {
    return this.data.tasks.find((o) => o.id !== t.id && o.inPlace && !o.waitingFor && (o.status === 'working' || o.status === 'needs') && o.createdAt <= t.createdAt && o.folders.some((f) => t.folders.includes(f)));
  }

  /** Starts tasks that were waiting for a folder, once the task ahead of them stops working there. */
  private startWaiting() {
    for (const w of this.data.tasks.filter((x) => x.waitingFor && x.status !== 'done')) {
      const ahead = this.data.tasks.find((x) => x.id === w.waitingFor);
      if (ahead && (ahead.status === 'working' || ahead.status === 'needs')) continue;
      const next = this.inPlaceAhead({ ...w, waitingFor: undefined });
      if (next && next.id !== w.id) {
        w.waitingFor = next.id;
        w.line = `Waiting for "${next.title}" to finish in your folder.`;
        continue;
      }
      w.waitingFor = undefined;
      w.line = 'Starting';
      this.queueTurn(w, () => this.taskTurn(w, w.brief));
    }
    this.store.changed();
  }

  /** Copies git-ignored files (like .env) into each new copy and runs the project's setup command there. */
  private async prepareCopies(t: Task) {
    const p = this.store.project(t.projectId);
    const list = t.worktrees.filter((w) => !w.inPlace && !w.removed);
    if (!list.length) return;
    t.setup = [];
    for (const w of list) {
      const patterns = p.copyFiles ?? (await ignoredEnvFiles(w.folderPath));
      let copied: string[] = [];
      try {
        copied = copyInto(w.folderPath, w.path, patterns);
      } catch {
        /* a file that can't be read stays out */
      }
      const command = (p.setup?.[w.folderPath] ?? guessSetup(w.folderPath)).trim();
      const entry = { folderName: w.folderName, copied, ...(command ? { command, running: true } : {}) };
      t.setup.push(entry);
      if (!command) continue;
      t.line = 'Setting up its copy: ' + command;
      this.store.changed();
      // npm ci with your folder's lock and a node_modules that matches it: cloned instead (copy-on-write, under a second).
      const cloned = await cloneNodeModules(w.folderPath, w.path, command).catch(() => null);
      if (cloned) {
        Object.assign(entry, { running: false, ok: true, seconds: Math.round(cloned.seconds), cloned: true });
        this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: `Set up ${w.folderName} without running ${command}: copied node_modules from your folder, whose lock file is the same (${cloned.seconds} s)` });
        continue;
      }
      const abort = new AbortController();
      this.aborts.set('task:' + t.id, abort);
      const r = await runSetup(command, w.path, abort.signal);
      this.aborts.delete('task:' + t.id);
      Object.assign(entry, { running: false, ok: r.ok, seconds: r.seconds, ...(r.output ? { output: r.output } : {}) });
      this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: r.ok ? `Ran the setup command in ${w.folderName}: ${command} (${duration(r.seconds)})` : `The setup command failed in ${w.folderName}: ${command}. The task was told.` });
    }
    this.store.changed();
  }

  /** Every place a task may change files: its own folder and its copies (or your folders, for a task working straight in them). */
  private writeRoots(t: Task): string[] {
    return [t.dir, ...t.worktrees.filter((w) => !w.removed && !w.merged).map((w) => w.path), this.scratch.dir(t.id), ...this.ownFolders(t)];
  }

  /** Plain folders of the bot the owner let it change, that this task works in. */
  private ownFolders(t: Task): string[] {
    const p = this.data.projects.find((x) => x.id === t.projectId);
    return (p?.folders || []).filter((f) => !f.isGit && f.canChange && t.folders.includes(f.path)).map((f) => f.path);
  }

  /** Where a task may go without macOS asking: its copies and scratch, the project's folders, uploads and the app's data folder. */
  private privacyScope(t: Task): PrivacyScope {
    const p = this.store.project(t.projectId);
    return { cwd: t.dir, allowed: [...this.writeRoots(t), ...p.folders.map((f) => f.path), this.files.dirOf(p.id), this.store.dir] };
  }

  private leadPrivacyScope(p: Project): PrivacyScope {
    return { cwd: this.leadHome(p), allowed: [this.leadHome(p), ...p.folders.map((f) => f.path), this.files.dirOf(p.id), this.store.dir] };
  }

  /** A protected place this tool call reaches that the owner hasn't already allowed for the task. */
  private privacyHit(t: Task, name: string, input: Record<string, unknown>): PrivacyHit | undefined {
    const h = toolHit(name, input, this.privacyScope(t));
    return h && !this.privacyAllowed.get(t.id)?.has(h.label) ? h : undefined;
  }

  /** What the delete rules need to know about a task: its scratch folder, where its commands start, when it started. */
  private taskPaths(t: Task): TaskPaths {
    return { scratch: this.scratch.dir(t.id), cwd: t.dir, since: t.createdAt };
  }

  /** On start: scratch folders of Done tasks, and old ones of tasks that are gone, are deleted. */
  sweepScratch(): void {
    this.scratch.sweep(this.data.tasks);
  }

  /** sweepScratch without holding up the server: the folders are removed in the background. */
  sweepScratchLater(): Promise<string[]> {
    return this.scratch.sweepLater(() => this.data.tasks);
  }

  /** The first pull request check, when start-up left it for later (startPolling(false)). */
  checkPrsNow() {
    this.schedulePrs(0);
  }

  /**
   * A shell command that names one of your project's folders, outside the task's own copies.
   * Copies live inside your repo (.surfers/worktrees), so the task's own copy paths are taken out first.
   */
  private touchesYourFolder(t: Task, command: string): string | undefined {
    if (t.inPlace) return undefined;
    const p = this.store.project(t.projectId);
    const home = os.homedir();
    const forms = (x: string) => {
      const out = new Set([x]);
      try {
        out.add(realPath(x));
      } catch {}
      for (const v of [...out]) if (home && v.startsWith(home + path.sep)) (out.add('~' + v.slice(home.length)), out.add('~' + v.slice(home.length).split(path.sep).join('/')));
      // Windows: the same folder is also written C:/Users/me/repo and, in Git Bash, /c/Users/me/repo.
      if (isWin) for (const v of [...out]) for (const w of winSpellings(v)) out.add(w);
      return [...out];
    };
    let rest = command;
    for (const own of this.writeRoots(t).flatMap(forms).sort((a, b) => b.length - a.length)) rest = rest.split(own).join(' ');
    for (const f of p.folders) {
      for (const form of forms(f.path)) {
        const i = rest.indexOf(form);
        if (i < 0) continue;
        const next = rest[i + form.length];
        if (next === undefined || /[\s/\\'"`;&|)]/.test(next)) return f.path;
      }
    }
    return undefined;
  }

  /** One turn of a task. Whatever goes wrong, it never stays looking busy. */
  private async taskTurn(t: Task, prompt: string, files: AttachedFile[] = [], delivered: Message[] = []) {
    try {
      await this.taskTurnInner(t, prompt, files, delivered);
    } catch (e) {
      console.error('[task turn]', t.id, e);
      this.askedAfterReady.delete(t.id);
      this.endRunsOf({ projectId: t.projectId, taskId: t.id }, 'failed');
      this.aborts.delete('task:' + t.id);
      this.dropWaiter(t, true);
      t.busy = this.turnQueued(t);
      if (this.data.tasks.includes(t) && t.status !== 'done') this.setQuestion(t, { kind: 'error', text: 'The task stopped: ' + (e as Error).message, options: ['Retry'] });
      this.store.changed();
    }
  }

  private async taskTurnInner(t: Task, prompt: string, files: AttachedFile[] = [], delivered: Message[] = []) {
    const p = this.store.project(t.projectId);
    // A reply turn on a task that already finished (you asked it a question) goes back to how it was, unless it changed something.
    if (this.askedAfterReady.has(t.id)) this.lookBefore.set(t.id, await this.lookOf(t));
    else this.lookBefore.delete(t.id);
    for (const m of delivered) m.delivery = 'read';
    t.busy = true;
    // An open form still needs you while the agent works; a turn that only waited on your pick is over.
    if (t.status !== 'needs' || !t.question) t.status = 'working';
    this.finished.delete(t.id);
    this.cardShown.delete(t.id);
    // Anything but a check-in (you wrote, a job reported back) starts over: no check-in waits any more.
    const checkIn = isCheckIn(prompt);
    if (!checkIn) this.checkIns.cancel(t.id);
    this.nativeBg.delete(t.id);
    this.store.changed();
    const readOnly = p.folders.filter((f) => t.folders.includes(f.path) && !f.isGit && !f.canChange).map((f) => f.path);
    const computer = await this.computerFor(p, t).then((c) => c && this.browserGate(p, t, c)).catch(() => null);
    const abort = new AbortController();
    this.aborts.set('task:' + t.id, abort);
    this.liveKeyOf.set(abort.signal, 'task:' + t.id);
    this.plainTold.delete(t.id);
    // The turn's answer so far, for the Ready summary: the last text that isn't a progress note.
    let last = undefined as Message | undefined;
    // The turn's newest reply with a choice card, which may not be its last text.
    let card = undefined as Message | undefined;
    // It went on working after that card (it decided itself, or built something): the card is history, not a question.
    let cardStale = false;
    // The app sent it back because its last turn waited on you with nothing to answer: once, never in a row.
    const sentBack = prompt.startsWith(NO_OPTIONS);
    // Things that changed under it since its last turn (a repo removed): told once, before anything else.
    const notices = t.notices?.splice(0) || [];
    if (!t.notices?.length) delete t.notices;
    if (notices.length) prompt = '[from the app]\n' + notices.map((n) => '- ' + n).join('\n') + '\n\n' + prompt;
    // Ego mode, every turn: some AIs only read the rules when their session starts, and Space names are how the owner
    // tells crew apart in Ego Lite.
    if (computer?.egoTools) prompt = `[Ego Lite] Start the name of every new Task Space you open with "${spacePrefix(p.name)}", like "${spacePrefix(p.name)}Apply to Xero".\n\n` + prompt;
    const notes = new TurnNotes();
    const run = this.startRun({ projectId: t.projectId, taskId: t.id });
    const agent: AgentId = t.agent || 'claude';
    const switched = !!t.sessionId && (t.sessionAgent || 'claude') !== agent;
    // Its session nears the size it is kept under and its AI doesn't summarise for the app: a new one from a handover.
    const trim = !switched && !!t.sessionId && needsTrim(agent, 'task', t.context, t.modelWindow);
    if (trim) delete t.context;
    const by = this.stampOf(agent, t.model, t.effort);
    run.run.by = by;
    const handover = switched || trim ? await this.handover(t, agent, trim ? 'trim' : 'switch') : '';
    const system = taskSystem(p, t, readOnly, this.memory.prompt(p.id, t), this.scratch.dir(t.id)) + this.skills.prompt(p.id) + (t.workflow ? workflowRules(t.workflow) : '') + this.dataStores.promptLines(p.id) + (computer ? computerRules(computer.label, 'task', computer) : '') + this.imageRules(p) + this.groupRulesFor(t, p) + (this.inCrewChat(t) && chatShape(p) === 'plain' ? plainTaskRules(p) : '') + this.groupAppLines(p, t) + (t.threadId ? '' : crewRules(p, this.data.projects));
    const req: TurnRequest = {
      role: 'task',
      agent,
      agentKey: await this.agents?.key(agent),
      writeRoots: this.writeRoots(t),
      prompt: handover + prompt,
      // If its program can't open the earlier session any more, the new one starts from a short recap and the list.
      ...(!switched && !trim && t.sessionId ? { fallback: this.resumeRecap(t) } : {}),
      attachments: files,
      sessionId: switched || trim ? undefined : t.sessionId,
      rulesSent: t.sessionRules,
      cwd: t.dir,
      env: this.scratch.env(t.id),
      extraDirs: [...readOnly, ...this.ownFolders(t), ...t.worktrees.filter((w) => !w.removed && !w.merged).map((w) => w.path), ...this.uploadsDir(p.id)],
      model: t.model,
      effort: t.effort,
      system,
      tools: [
        ...this.taskTools(t),
        this.artifactTool(p, { projectId: p.id, taskId: t.id, ...(this.groupOf(t) ? { groupId: this.groupOf(t)!.id } : {}) }, () => [...this.writeRoots(t), ...p.folders.map((f) => f.path), this.files.dirOf(p.id)], true),
        ...(t.workflow ? this.workflowTools(t, computer?.egoTools ? null : computer) : []),
        ...(t.worktrees.some((w) => !w.inPlace) ? [this.openPrTool(t), this.mergeTool(t)] : []),
        ...this.dataTools(p, t),
        ...this.lifeTools(p, t),
        ...this.imageTools(p, { projectId: p.id, taskId: t.id }, [...this.writeRoots(t), ...p.folders.map((f) => f.path)]),
        run.tool(),
        // Ego mode: crew drive Ego Lite with its own CLI through Bash, so no computer_ tools.
        ...(computer && !computer.egoTools
          ? computerTools(
              computer,
              t.dir,
              [...this.writeRoots(t), ...p.folders.map((f) => f.path), this.files.dirOf(p.id)],
              async ({ site, reason }) => {
                const title = site ? `Sign in to ${site} on ${computer.label}` : `Take over ${computer.label}`;
                return this.ask(t, {
                  kind: 'computer',
                  text: title,
                  detail: reason,
                  options: ['Done — hand back', 'Skip for now'],
                  computer: { key: computer.key || p.computer || '', name: computer.label, ...(site ? { site } : {}) },
                });
              },
            )
          : []),
      ],
      disallowedTools: [],
      mcpServers: (await this.mcp?.configsFor(p, 'task')) || {},
      apiKey: await this.secrets.get('claude'),
      canUseTool: (name, input) => this.taskPermission(t, name, input),
      permissionMode: p.commands === 'auto' ? 'auto' : 'default',
      preCheck: (name, input) => this.taskRule(t, name, input),
      onText: (s) => {
        last = this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'assistant', text: s, by });
        notes.text(last);
        if (chooseQuestion(s) !== null) {
          card = last;
          cardStale = false;
          this.cardShown.add(t.id);
        }
      },
      onStep: (s, tool, id) => {
        const marked = notes.step(tool);
        if (card && makesNotes(tool)) cardStale = true;
        if (last?.progress) last = undefined;
        // The screen shows "Using <computer>" only for a little while after a computer step, not for the whole turn.
        if (ownToolName(tool || '').startsWith('computer_')) t.computerAt = Date.now();
        // The run keeps every step; the task keeps only its latest, for its card while it works.
        t.steps = [s];
        t.line = s + '.';
        t.updatedAt = Date.now();
        this.touch(p, t.title + ': ' + s, t);
        this.keepRunLast(run);
        this.hinted(run, { projectId: t.projectId, taskId: t.id }, marked, () => run.step(s, tool, id));
      },
      onToolResult: (id, failed, sure) => {
        this.hinted(run, { projectId: t.projectId, taskId: t.id }, [], () => run.toolResult(id, failed));
        if (failed || sure !== false) this.checkEnded(id, !failed);
      },
      onThinking: (s) => {
        this.keepRunLast(run);
        this.hinted(run, { projectId: t.projectId, taskId: t.id }, [], () => run.thinking(s));
      },
      onToolUse: (name, input, id) => {
        // An agent opening Finder, an app or a file from its shell: logged, so it can be told apart from the app's own.
        if (name === 'Bash') for (const o of shellOpens(String(input.command || ''))) logOpen('from an agent\'s shell', o, `task ${t.id} (${t.title})`);
        if (name === 'Bash') this.sawCheck(t, String(input.command || ''), id);
        const bg = nativeBackground(name, input);
        if (bg) this.nativeBg.set(t.id, [...(this.nativeBg.get(t.id) || []), bg]);
      },
      onTokens: (sessionId, total) => {
        const used = turnUse(t.sessionTokens, sessionId, total);
        run.run.tokens = addUse(run.run.tokens, used);
        t.tokens = addUse(t.tokens, used);
        this.usageLog.add(Date.now(), agent, t.projectId, t.id, used);
        t.sessionTokens = sessionId ? { ...total, sessionId } : undefined;
        this.store.changed();
      },
      onContext: (n) => (t.context = n),
      onWindow: (n) => (t.modelWindow = n),
      // The CLI gave up on a call to the app while it waited on you: your answer has nowhere to go in this turn.
      onToolDropped: () => this.dropWaiter(t),
      signal: abort.signal,
    };
    if (trim) req.onStep(TRIMMED, 'Compact');
    const res = await this.runEngine({ projectId: t.projectId, taskId: t.id }, req);
    const halted = this.halted.get(t.id);
    this.endRun(run, halted === 'stopped' || halted === 'interjected' ? 'stopped' : res.error ? 'failed' : undefined);
    this.aborts.delete('task:' + t.id);
    // Shell checks whose result never came (engines that only say when one fails): they stay "ran".
    for (const [id, key] of this.checkCalls) if (!id.startsWith('job:') && key.startsWith(t.id + '\n')) this.checkCalls.delete(id);
    this.dropWaiter(t, true);
    if (!halted && !res.error) this.agents?.signInWorked(agent);
    t.sessionRules = rulesAfter(res, { sessionId: t.sessionId, rules: t.sessionRules }, system);
    if (res.sessionId) {
      t.sessionId = res.sessionId;
      t.sessionAgent = agent;
      // The handover went; the old AI's context size says nothing about the new session.
      if (switched) {
        delete t.handover;
        if (agent !== 'claude') delete t.context;
      }
    }
    this.halted.delete(t.id);
    if (halted === 'deleted') {
      this.plainWaiting.delete(t.id);
      return;
    }
    // Drain any non-paused 'next' queued follow-ups before deciding whether the task is idle or ready.
    const drained = !halted && !res.error ? this.drainTaskQueue(t) : false;
    // You wrote while it was ending (or a queued follow-up was just drained): your turn is next, so it stays busy.
    const answered = drained || this.turnQueued(t);
    t.busy = answered;
    // Claude's own background work left running, or a check-in on it that didn't finish: check back on it later.
    const bgLeft = this.nativeBg.get(t.id) || [];
    this.nativeBg.delete(t.id);
    let checking = false;
    // Where the turn left it (finish may have made it Ready or Done), and the choice its last reply offers, if any.
    const ended: string = t.status;
    // A closing line after the card ("Pick one above") would close the card in the chat and, in a thread, be the
    // only thing posted. They become one reply, so the options are always in the last thing it said.
    const waits = this.finished.has(t.id) && ended === 'needs' && !t.question;
    const unfinished = !this.finished.has(t.id) && ended === 'working';
    // The card still asks you when nothing but talk came after it, or the turn says outright that it waits on you.
    const asking = card && !answered && !halted && !res.error && (!cardStale || waits) && this.data.messages.includes(card) ? card : undefined;
    if (asking && !last) last = asking;
    else if (asking && last && asking !== last) last = this.joinCard(asking, last);
    const pick = !answered && last ? chooseQuestion(last.text) : null;
    // It waits on you (finish with waiting_on_owner, or it ends on words like "once you pick one") but its reply holds
    // no options and no question: you would be left with nothing to answer. The app sends it back for them, once.
    // A task you only asked something (it was Ready or Done) is left alone: its reply is an answer.
    const empty = !answered && !halted && !res.error && !pick && !t.question && !bgLeft.length && !this.jobs.runningFor(t.id).length;
    const nothing = empty && waits && (!last || asksNothing(last.text));
    const lost = !sentBack && (nothing || (empty && unfinished && !!last && !this.lookBefore.has(t.id) && waitsForPick(last.text)));
    // In a thread, the reply goes up first, before the task's status settles (Ready, Done) and before that sends a
    // notification: the owner sees the reply, then the bot stop, then the ping. Settling can take seconds (git looks).
    // A reply the app sends back for its options stays out of the thread; the one with the options goes there.
    if (t.threadId && !halted) this.threadReply(t, res.error || (lost && nothing) ? undefined : last);
    // A plain crew chat has no task to open: what the turn ended on goes in the chat in full, the same way.
    else if (!t.threadId) this.plainReply(t, halted || res.error ? undefined : last, !!halted || (lost && nothing));
    if (halted === 'stopped') {
      this.pauseQueued(t.projectId, t.id);
      this.setQuestion(t, { kind: 'error', text: 'You stopped this task.', options: ['Continue'] });
      p.pending.push(`Task "${t.title}" (${t.id}) was stopped by the owner.`);
    } else if (halted === 'interjected') {
      this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: 'Interjected mid-turn.' });
    } else if (res.error && (res.signIn || isSignInError(res.error))) {
      // Sign-in expired: Needs you, with Sign in on the card; Continue picks up on the same session once you're back.
      this.agents?.signInFailed(agent);
      const via = this.agents?.lostSignIn(agent) === 'key' ? 'key' : 'plan';
      this.setQuestion(t, { kind: 'error', signIn: agent, text: signInLine(AGENTS[agent].label, via).replace(/ to carry on\.$/, ', and it carries on from here.'), options: ['Continue'] });
      p.pending.push(`Task "${t.title}" (${t.id}) stopped: its ${AGENTS[agent].label} sign-in expired.`);
    } else if (res.error) {
      this.setQuestion(t, { kind: 'error', text: res.error, options: ['Retry'] });
      p.pending.push(`Task "${t.title}" (${t.id}) stopped: ${res.error}`);
    } else if (lost) {
      this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: 'Its reply had no options to pick from, so the app asked it to send them.' });
      t.status = 'working';
      t.line = 'Sending the options…';
      t.updatedAt = Date.now();
      this.queueTurn(t, () => this.taskTurn(t, NO_OPTIONS_PROMPT));
    } else if (sentBack && nothing) {
      // Sent back once and it still shows nothing to answer: the app asks for it, with what the task said it waits on.
      const said = t.line && t.line !== 'Waits for your pick.' ? ' It said: ' + t.line : '';
      this.setQuestion(t, { kind: 'error', text: NO_OPTIONS_CARD + said, options: ['Ask again'] });
      p.pending.push(`Task "${t.title}" (${t.id}) waits on the owner but showed them no options.`);
    } else if (sentBack && !pick && unfinished && last && (last.text.includes('?') || waitsForPick(last.text)) && plainSummary(last.text)) {
      // Sent back for options, it asked its question in words instead: still waiting on you, not Ready.
      this.waitOnOwner(t, plainSummary(last.text));
    } else if (pick && (ended === 'ready' || waits || unfinished)) {
      // It ended on a choice for you (a plan, a mock or options to pick from): it waits for you, it isn't finished,
      // even when it called finish first.
      this.waitOnOwner(t, pick);
    } else if (pick && ended === 'done') {
      // Resolved, but it still offers a choice: no Next card under it.
      delete t.nextSteps;
    } else if (!this.finished.has(t.id) && t.status === 'working' && !answered) {
      const runningJobs = this.jobs.runningFor(t.id);
      if (runningJobs.length > 0) {
        // Offloaded work to a background job: stay calmly Working until it reports back.
        t.line = runningJobs.length === 1 ? `Waiting on ${runningJobs[0].label}…` : `Waiting on ${runningJobs.length} background jobs…`;
        t.updatedAt = Date.now();
      } else if ((bgLeft.length || (checkIn && this.checkIns.active(t.id))) && this.checkIns.schedule(t.id, bgLeft)) {
        // It left Claude's own background work running: the app checks back on it every few minutes, a few times.
        checking = true;
        const labels = this.checkIns.labels(t.id);
        t.line = `Checking back on ${labels.length === 1 ? labels[0] : 'its background work'} in 5 minutes…`;
        t.updatedAt = Date.now();
      } else {
        const summary = plainSummary(last?.text || '');
        if (!this.saidDone(t) && (await this.wrapUp(t, () => this.onlyAnswered(t)))) this.backToReady(t, this.askedAfterReady.get(t.id));
        else if (!workflowDone(t.workflow)) {
          // It stopped partway through your workflow: you decide whether it goes on or skips the step.
          const s = liveStep(t.workflow)!;
          this.setQuestion(t, { kind: 'error', step: true, text: `It stopped on step ${t.workflow!.steps.indexOf(s) + 1}, "${s.title}", before finishing it.`, options: ['Continue', SKIP_STEP] });
        } else if (!summary) {
          // No finish and no closing reply: it was cut off (an agent's quota or a crash it didn't report) or forgot to
          // finish. That isn't Ready: you decide whether it carries on.
          this.setQuestion(t, { kind: 'error', text: 'It stopped without finishing or saying what it did.', options: ['Continue'] });
          p.pending.push(`Task "${t.title}" (${t.id}) stopped without finishing or a summary; the owner can tell it to continue.`);
        } else await this.markReady(t, summary, []);
      }
    }
    if (!checking) this.checkIns.cancel(t.id);
    // What the next turn needs to know about your message (it was Ready or Done) stays for that turn.
    if (!answered) {
      this.lookBefore.delete(t.id);
      this.askedAfterReady.delete(t.id);
    }
    await this.wrapUp(t, () => this.refreshOverlaps(t).catch(() => undefined));
    // The plan moves on now that the status has settled (its reply went up above).
    if (t.threadId && !halted) this.settleThread(t.threadId);
    this.plainTold.delete(t.id);
    this.store.changed();
  }

  /**
   * One reply out of a turn's choice card and the text it wrote after it, unless you answered in between. The card's
   * message goes and the later one holds both, so it still sits after the turn's run.
   */
  private joinCard(card: Message, last: Message): Message {
    const all = this.data.messages;
    const at = all.indexOf(card);
    const end = all.indexOf(last);
    if (at < 0 || end < at || last.progress || chooseQuestion(last.text) !== null) return last;
    const mine = (m: Message) => m.projectId === card.projectId && m.taskId === card.taskId;
    if (all.slice(at + 1, end).some((m) => mine(m) && (m.role === 'user' || m.role === 'form'))) return last;
    last.text = card.text.trimEnd() + '\n\n' + last.text.trimStart();
    all.splice(at, 1);
    this.store.changed();
    return last;
  }

  /** The group part of a thread task's prompt: who else is in the group and how to hand off. */
  private groupRulesFor(t: Task, p: Project): string {
    const th = t.threadId ? this.threadList.find((x) => x.id === t.threadId) : undefined;
    const g = th && this.groupList.find((x) => x.id === th.groupId);
    if (!th || !g) return '';
    return groupTaskRules(g, membersOf(g, this.data.projects), p, th.plan?.find((i) => i.id === t.planItemId)?.text);
  }

  /**
   * Every file each copy changed, by copy path, as last read this run. The state keeps the first CHANGED_MAX names
   * only (capChanged); overlaps are found from the whole list, falling back to the kept one after a restart.
   */
  private changedFull = new Map<string, string[]>();
  private changedOf(w: Worktree): string[] {
    return this.changedFull.get(w.path) || w.changed || [];
  }

  /** Updates which files a task changed, then which open tasks of its project changed the same ones. */
  private async refreshOverlaps(t: Task) {
    for (const w of t.worktrees.filter((x) => !x.merged && !x.removed && !x.inPlace)) {
      const all = await changedNames(w.path, w.baseCommit);
      this.changedFull.set(w.path, all);
      capChanged(w, all);
    }
    const open = this.tasksOf(t.projectId).filter((x) => x.status !== 'done' && x.worktrees.some((w) => w.changed?.length && !w.merged && !w.removed));
    for (const a of this.tasksOf(t.projectId)) {
      const mine = a.status === 'done' ? [] : a.worktrees.filter((w) => !w.merged && !w.removed);
      const found = open
        .filter((b) => b.id !== a.id)
        .map((b) => {
          const files = mine.flatMap((w) => {
            const other = b.worktrees.find((x) => x.folderPath === w.folderPath && !x.merged && !x.removed);
            if (!other) return [];
            const theirs = new Set(this.changedOf(other));
            return this.changedOf(w)
              .filter((f) => theirs.has(f))
              .map((f) => (a.worktrees.length > 1 ? w.folderName + '/' + f : f));
          });
          return { taskId: b.id, title: b.title, files };
        })
        .filter((o) => o.files.length);
      if (found.length) a.overlaps = found;
      else delete a.overlaps;
    }
  }

  /** You asked a finished task something and its reply changed nothing. */
  private async onlyAnswered(t: Task): Promise<boolean> {
    const look = this.lookBefore.get(t.id);
    return look !== undefined && (await this.lookOf(t)) === look;
  }

  /**
   * The earlier work still waits with its own summary, so there is nothing new to announce. A Done task you
   * only asked something goes back to Done, and the copy made when it reopened goes again.
   */
  private backToReady(t: Task, was?: AskedAfter) {
    // Reopened, it stays open until you close it: Ready with Mark it done, not Resolved again.
    const keepOpen = was?.status === 'done' && !!t.reopenedAt;
    t.status = keepOpen ? 'ready' : was?.status || 'ready';
    if (was) t.line = keepOpen ? (t.summary ? replyText(t.summary) : 'Answered.') : was.line;
    if (keepOpen) t.nextSteps = this.openSteps(t, t.nextSteps, writtenFiles(t).length > 0);
    t.question = undefined;
    t.updatedAt = Date.now();
    if (was?.settled) {
      // Only asked about merged or finished work: it goes back to settled, and the copy made for the question goes again.
      t.settled = was.settled;
      if (was.reopenedAt) t.reopenedAt = was.reopenedAt;
      else delete t.reopenedAt;
      if (t.settled.kind !== 'finished') t.nextSteps = [{ ...MARK_DONE(false), recommended: true }];
    }
    if (t.status === 'done' || was?.settled) this.tidyCopies(t);
    this.store.changed();
  }

  /**
   * The task showed a plan, a mock or options and waits for your pick before it builds: Needs you, not Ready or
   * Resolved. No question card: the choice card in its chat (or what it asked) is the question, and your next
   * message to the task, typed or tapped, starts its next turn.
   */
  private waitOnOwner(t: Task, what: string) {
    // An open form already asks you, with its own card.
    if (t.question?.kind === 'form') return;
    // Next steps from an earlier finish would only sit under the choice card.
    delete t.nextSteps;
    t.status = 'needs';
    t.question = undefined;
    t.line = replyText(what);
    t.updatedAt = Date.now();
    const p = this.store.project(t.projectId);
    const told = this.crewNews(t, 'ask', what, 'pick');
    p.pending.push(`Task "${t.title}" (${t.id}) waits for the owner's pick: ${replyText(what)}${told ? TOLD : ''}`);
    this.touch(p, t.title + ': ' + replyText(what), t);
    this.store.changed();
  }

  /** finish_step and stuck_on_step, for a task that follows a workflow. */
  private workflowTools(t: Task, computer: ComputerTarget | null): ToolSpec[] {
    const p = this.store.project(t.projectId);
    return stepTools(t, {
      roots: () => [...this.writeRoots(t), ...p.folders.map((f) => f.path), ...this.uploadsDir(p.id)],
      cwd: () => t.worktrees.find((w) => !w.removed && !w.merged)?.path || t.dir,
      sandboxShot: computer
        ? async () => {
            const r = await computer.act({ action: 'screenshot' });
            if (!r.image) throw new Error('the sandbox sent no picture');
            return r.image;
          }
        : undefined,
      prLinks: () => this.prsOf(t).map((r) => r.url),
      ask: (text) => this.ask(t, { kind: 'question', step: true, text, options: [TRY_AGAIN, SKIP_STEP] }),
      changed: () => this.store.changed(),
      signal: () => this.aborts.get('task:' + t.id)?.signal,
    });
  }

  /** open_pr: the Review screen's Open pull request button, for the task itself, when the owner, its brief or a workflow step asks. */
  private openPrTool(t: Task): ToolSpec {
    return {
      name: 'open_pr',
      description: "Save your work, push your branch and open a pull request for each repo you changed, the same as the Open pull request button on the Review screen. Use it when the owner or your brief asks for a pull request, or a step of the owner's workflow does. Calling it again pushes your latest work to the pull requests already open; pass the description again only when it should change. " + PR_TEXT_RULE,
      shape: PR_SHAPE,
      run: async (a) => {
        const text = prTextOf(a);
        const gap = this.prTextMissing(t, text);
        if (gap) return gap;
        try {
          return prWords(await this.prLinks(t.id, text));
        } catch (e) {
          return 'Could not open a pull request: ' + (e as Error).message;
        }
      },
    };
  }

  /** merge: the task merges its own work when the owner or its brief asks. */
  private mergeTool(t: Task): ToolSpec {
    return {
      name: 'merge',
      description: "Merge your work when the owner or your brief asks: merges your pull requests on GitHub or Bitbucket (opening them first if there are none yet), and merges repos without a remote into the owner's folder once this turn ends, like the Merge here button. Pass when='checks_pass' when the owner asks to merge automatically once all CI checks pass. Saves your work first. When it has to open the pull request, " + PR_TEXT_RULE[0].toLowerCase() + PR_TEXT_RULE.slice(1),
      shape: {
        method: z.enum(MERGE_METHODS).optional().describe('How to merge pull requests: squash (default), merge or rebase. Use what the owner asks for.'),
        when: z.enum(['now', 'checks_pass']).optional().describe('Use checks_pass to arm auto-merge when all CI checks pass instead of merging immediately.'),
        ...PR_SHAPE,
      },
      run: async (a) => {
        const text = prTextOf(a);
        const gap = this.prTextMissing(t, text);
        if (gap) return gap;
        if (text) t.prText = text;
        return a.when === 'checks_pass' ? this.armTaskAutoMerge(t, a.method || 'squash') : this.mergeTask(t, a.method || 'squash', true);
      },
    };
  }

  /** Arms hybrid auto-merge on a task's open pull requests (opening them first when needed). */
  private async armTaskAutoMerge(t: Task, method: MergeMethod): Promise<string> {
    if (t.status === 'done') return 'That task is already done.';
    await this.linkPrs(t).catch(() => {});
    const live = t.worktrees.filter((w) => !w.merged && !w.removed);
    if (live.length && !this.prsOf(t).some((r) => r.state === 'open' && r.number)) {
      await this.openPrs(t.id, true).catch(() => {});
    }
    const open = this.prsOf(t).filter((r) => r.state === 'open' && r.number);
    if (!open.length) return 'No open pull request to arm auto-merge on.';
    const out: string[] = [];
    for (const pr of open) {
      try {
        const res = await this.enableAutoMerge(pr.id, method);
        out.push(res.note);
      } catch (e) {
        out.push(`#${pr.number}: ${(e as Error).message}`);
      }
    }
    return out.join(' ');
  }

  /**
   * Merges a task's work from chat. Repos with a host: its pull requests are merged there (opened first when
   * missing). Repos without one: merged into your folder like Merge here. later runs that local part, and
   * closing the task, after the task's own turn, because it removes the copy the task works in.
   */
  private mergeTask(t: Task, method: MergeMethod, later: boolean): Promise<string> {
    const live = this.prsOf(t).filter((r) => r.state === 'open' && r.number);
    return this.appStep(t, live.length === 1 ? `Merging pull request #${live[0].number}` : 'Merging', () => this.mergeTaskInner(t, method, later));
  }

  private async mergeTaskInner(t: Task, method: MergeMethod, later: boolean): Promise<string> {
    if (t.status === 'done') return 'That task is already done.';
    if (t.worktrees.some((w) => w.inPlace)) return "This task works straight in the owner's folder, so merge there with git or gh.";
    const p = this.store.project(t.projectId);
    const folderOf = (w: Worktree) => p.folders.find((f) => f.path === w.folderPath);
    const live = t.worktrees.filter((w) => !w.merged && !w.removed);
    const hosted = live.filter((w) => (folderOf(w)?.host || 'none') !== 'none');
    const local = t.worktrees.filter((w) => !w.merged && (folderOf(w)?.host || 'none') === 'none');
    const out: string[] = [];
    if (hosted.length) {
      await this.linkPrs(t).catch(() => {});
      try {
        const r = await this.openPrs(t.id, true);
        if (r.made.length) out.push('Opened ' + r.made.map((x) => x.url).join(', ') + '.');
        if (r.errors.length) out.push(r.errors.join(' '));
      } catch (e) {
        out.push((e as Error).message);
      }
      for (const pr of this.prsOf(t).filter((r) => r.state === 'open' || r.state === 'untracked')) {
        const folder = p.folders.find((f) => f.name === pr.folderName);
        const api = folder && pr.number ? await this.host(folder) : undefined;
        if (!folder || !api || !pr.number) {
          out.push(folder?.host === 'github' ? `Can't merge ${pr.url} from the app: it needs the GitHub CLI (gh), signed in under Settings, Accounts. Merge it on GitHub, or with gh.` : `Can't merge ${pr.url} from the app: it isn't signed in to ${folder?.host || 'that host'}. Merge it there.`);
          continue;
        }
        // Merged or closed already (by the agent with gh, or on the host): say so rather than fail to merge it.
        const now = await api.refresh(folder, pr.number).catch(() => undefined);
        if (now && now.state !== 'open') {
          Object.assign(pr, { state: now.state, updatedAt: Date.now() });
          out.push(`${pr.url} is already ${now.state}.`);
          continue;
        }
        try {
          await api.mergePr(folder, pr.number, method);
          Object.assign(pr, { state: 'merged', updatedAt: Date.now() });
          out.push('Merged ' + pr.url + '.');
          this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: `Merged pull request #${pr.number}.` });
        } catch (e) {
          out.push(`Couldn't merge ${pr.url}: ${(e as Error).message}`);
        }
      }
      this.store.changed();
      this.checkPrsSoon();
    }
    const finish = async () => {
      let aside = false;
      for (const w of local) {
        try {
          if (await this.mergeHere(t, p, w)) aside = true;
        } catch (e) {
          this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: (e as Error).message });
          return;
        }
      }
      const prs = this.prsOf(t).filter((r) => r.state !== 'closed');
      const left = await this.unmerged(t);
      if (t.status !== 'done' && (prs.length || local.length) && !left.prs.length && !left.repos.length) {
        this.settle(t, 'merged', local.length ? (aside ? 'Merged into ' + (local[0].baseBranch || 'its base') + ', your folder untouched' : 'Merged here') : 'Merged on ' + prs[0].host);
      }
    };
    if (!hosted.length && !local.length) return 'Nothing to merge.';
    const names = local.map((w) => w.folderName).join(', ');
    if (later) {
      if (local.length) out.push(`${names} will be merged into the owner's folder when this turn ends.`);
      this.queue('task:' + t.id, finish);
    } else {
      await finish();
      if (local.length && t.worktrees.every((w) => w.merged || !local.includes(w))) out.push(`Merged ${names} into the owner's folder.`);
    }
    return out.join(' ') || 'Nothing to merge: no repo has changes from its base branch.';
  }

  /** Merge on a Ready notification (Mac or iPhone): what merge_task does, with nothing more asked. */
  mergeFromNote(taskId: string): Promise<string> {
    const t = this.store.task(taskId);
    return this.mergeTask(t, 'squash', this.running(t));
  }

  /**
   * An agent's open_pr, merge, open_task_pr or merge_task would open a new pull request with no description yet:
   * what to write first. Empty when it has one (now or from finish), or every repo already has an open pull request.
   */
  private prTextMissing(t: Task, text: PrText | undefined): string {
    if (text && !prTextGap(text)) return '';
    if (!text && t.prText && !prTextGap(t.prText)) return '';
    const live = t.worktrees.filter((w) => !w.merged && !w.removed && !w.inPlace);
    if (!live.length || live.every((w) => this.prsOf(t).some((r) => r.state === 'open' && r.folderName === w.folderName))) return text && prTextGap(text) && !text.body ? `The description is missing ${prTextGap(text)}. ${PR_TEXT_RULE}` : '';
    return `Write the pull request description first: pass ${prTextGap(text)}. ${PR_TEXT_RULE}`;
  }

  /** Opens pull requests for a task and says which links are new and which were already open. */
  private async prLinks(taskId: string, text?: PrText): Promise<PrOutcome> {
    const r = await this.openPrs(taskId, false, text);
    const urls = (list: PullRequest[]) => list.map((x) => x.url);
    return { made: urls(r.made), already: urls(r.already), pushed: urls(r.pushed), errors: r.errors };
  }

  private taskTools(t: Task): ToolSpec[] {
    return [
      {
        name: 'ask_user',
        description: 'Ask the owner a question and wait for the answer. Give two to four short options.',
        shape: { question: z.string(), options: z.array(z.string()).max(4) },
        run: (a) => this.ask(t, { kind: 'question', text: a.question, options: a.options }),
      },
      this.formTool({ projectId: t.projectId, taskId: t.id }),
      this.schedulePromptTool(t.projectId, t.id),
      ...this.memoryTools(this.store.project(t.projectId), t),
      ...this.skillTools(this.store.project(t.projectId), t),
      {
        name: 'update_checklist',
        description: 'Keep the owner\'s "Fixed and left" list for this task: what is done and what is still open. Each call replaces the whole list, so send every item each time. 2 to 8 short items.',
        shape: {
          items: z.array(z.object({ text: z.string().describe('A few plain words, like "Login button works on Safari"'), done: z.boolean() })).max(12),
        },
        run: async (a) => {
          t.checklist = cleanChecklist(a.items);
          t.updatedAt = Date.now();
          this.store.changed();
          const open = t.checklist.filter((x) => !x.done).length;
          return `Saved. ${t.checklist.length - open} of ${t.checklist.length} done.`;
        },
      },
      {
        name: 'finish',
        description: t.worktrees.length
          ? 'Say the task is done, once every item on your list is done. The app commits the change. It stays Ready until its work is merged, then it is Resolved; with nothing to merge it is Resolved right away, unless you made files for the owner or they are still sending changes, then it stays Ready for them.'
          : 'Say the task is done, once every item on your list is done. It is Resolved right away, unless you made files for the owner or they are still sending changes: then it stays Ready for them to look at.',
        shape: {
          summary: z.string().describe(t.worktrees.length ? 'One or two plain sentences: what changed, do tests pass' : 'One or two plain sentences: what you found or made, and which file it is in'),
          notes: z
            .array(z.object({ text: z.string().describe('One short plain sentence'), path: z.string().optional().describe('The memory file it belongs in, from the index, like git/rules.md. A new path makes a new file.') }))
            .max(3)
            .optional()
            .describe('Up to three lasting facts worth remembering for future tasks'),
          incomplete: z.string().optional().describe('Only if part of the work failed or is missing: one plain sentence on what'),
          ...(t.worktrees.length
            ? {
                nothing_to_merge: z.boolean().optional().describe('True when the owner asked for something to look at (a mock, an artifact, a page, a report), not a change to their repo, and the only files you added to a repo are that. Leave it out when the owner wants your files in their repo.'),
                pr: z.object(PR_SHAPE).optional().describe('When you changed a repo: the pull request description, used whenever one is opened for this task (even by the owner\'s button). Same fields as open_pr.'),
              }
            : {}),
          waiting_on_owner: z
            .boolean()
            .optional()
            .describe('True when you only showed a plan, a mock or options and wait for the owner to pick before you build. The task shows Needs you and stays open instead of Ready or Resolved. The owner does not see the summary: put the question and every option in your last reply, in a [!CHOOSE] block.'),
          resolve: z
            .boolean()
            .optional()
            .describe('True only when the owner said the work is done or asked to close the task (like tapping Mark it done): it is Resolved even with files it made. Anything left to merge still keeps it Ready.'),
          ...(t.routineId
            ? {
                quiet: z
                  .boolean()
                  .optional()
                  .describe('True when this routine run found nothing new or changed nothing worth buzzing the owner about. Resolves silently in run history.'),
              }
            : {}),
          next_steps: z
            .array(
              z.object({
                label: z.string().describe('What the owner would say, a few words, like "Merge PR #12" or "Take screenshots"'),
                line: z.string().optional().describe('One short line on what happens'),
                action: z.enum(NEXT_ACTIONS).optional().describe('merge, open_pr, screenshots or other'),
              }),
            )
            .max(3)
            .optional()
            .describe('Up to three next steps the owner can tap, your recommendation first. A tap sends the label to you as their message.'),
        },
        run: async (a) => {
          if (a.waiting_on_owner) {
            this.finished.add(t.id);
            this.waitOnOwner(t, a.summary || 'Waits for your pick.');
            // The owner never sees this summary: whether they have options depends on the replies of this turn.
            return this.cardShown.has(t.id)
              ? 'Waiting: the task shows Needs you and stays open. Your choice card is already in the chat, so end your turn now with no further reply, then build when they answer.'
              : 'Waiting: the task shows Needs you and stays open. The owner has NOT seen any options yet: they see only your replies, not this summary, tool inputs or the notes you wrote between tool calls. End your turn with one reply that holds the question and every option in full in a [!CHOOSE] block (or one question ending in a question mark when there are no options). Never point at options "above". Build when they answer.';
          }
          const open = liveStep(t.workflow);
          if (open) {
            open.sentBack = 'Tried to finish before this step was done';
            this.store.changed();
            return `Not yet. Your workflow is on ${stepLabel(t.workflow!, open)}. Finish it with finish_step first, then the rest, then call finish.`;
          }
          const left = (t.checklist || []).filter((x) => !x.done);
          if (left.length && !a.incomplete?.trim()) {
            return `Not yet. ${left.length === 1 ? 'One item' : left.length + ' items'} on your list ${left.length === 1 ? 'is' : 'are'} still open: ${left.map((x) => '"' + x.text + '"').join(', ')}. Finish ${left.length === 1 ? 'it' : 'them'} and tick ${left.length === 1 ? 'it' : 'them'} off with update_checklist. If you are blocked, ask the owner with ask_user. If ${left.length === 1 ? 'it' : 'they'} can't be done, call finish with incomplete saying why.`;
          }
          const prText = a.pr ? prTextOf(a.pr) : undefined;
          if (prText && !prTextGap(prText)) t.prText = prText;
          if (!a.resolve && !this.saidDone(t) && (await this.onlyAnswered(t))) {
            this.finished.add(t.id);
            this.backToReady(t, this.askedAfterReady.get(t.id));
            return 'Nothing changed since the last time you finished, so the task stays as it was. Stop here.';
          }
          // Changed code with no check seen: asked once to run the project's checks. The next finish goes through.
          if (!a.nothing_to_merge && !a.resolve && !a.incomplete?.trim() && (await this.proofNudge(t))) return PROOF_NUDGE;
          this.finished.add(t.id);
          await this.markReady(t, a.summary, a.notes || [], a.incomplete, a.nothing_to_merge === true, a.next_steps, a.quiet === true, a.resolve === true);
          if (t.status === 'done') return 'Resolved: there is nothing to merge, so the task is closed. Stop here.';
          return t.hasChanges === false && !t.report?.incomplete
            ? 'Ready: nothing to merge, but the owner has your files to look at or is still sending changes. It is Resolved when they say it is done (then call finish with resolve: true). Stop here.'
            : 'Ready: it is Resolved once its work is merged. Stop here.';
        },
      },
      {
        name: 'hand_to_lead',
        description:
          "Pass something the owner asked you for to the lead when it is outside your brief or your folders (another repo, separate work, needs a new task). The lead decides: starts a task, sends it back to you, or answers the owner. Returns at once; carry on with your own work.",
        shape: {
          request: z.string().describe("What the owner asked for, in the owner's words where possible"),
          context: z.string().optional().describe("Why you aren't doing it yourself (another repo, out of your brief's scope, needs a new task), and anything the lead needs: paths, errors, findings"),
        },
        run: async (a) => this.handToLead(t, a.request, a.context),
      },
      {
        name: 'switch_model',
        description:
          'Only when the owner asks you to switch to another model or AI ("switch to Gemini 4 Neon", "use Sonnet"). It applies from your next turn: say so in one line and end your turn. Moving to another AI starts a new session from a handover of this task.',
        shape: {
          model: z.string().describe('The model or AI the owner named, like "Gemini 4 Neon", "Sonnet 5.5" or "ChatGPT"'),
          effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
          full_history: z.boolean().optional().describe('Only when the owner asks for the whole conversation to go along. It costs more on every later turn.'),
        },
        run: async (a) => this.switchModelTool(t, a.model, a.effort, a.full_history),
      },
      {
        name: 'list_prs',
        description: 'List the pull requests of this task and their state.',
        shape: {},
        run: async () => prLines(this.prsOf(t)),
      },
      ...this.backgroundJobTools(t),
      ...(t.threadId
        ? [
            {
              name: 'ask_bot',
              description: 'Hand part of the work to another bot in this group thread: their result, or work in their area. They get your ask at once and their answer comes back to you. Carry on with your own part meanwhile.',
              shape: { bot: z.string().describe('Their name, as listed in your instructions'), ask: z.string().describe('A clear ask with what they need to know, like "The page is live at https://…; draft the announcement post."') },
              run: async (a: { bot: string; ask: string }) => this.askBot(t, a.bot, a.ask),
            } satisfies ToolSpec,
          ]
        : [this.askCrewTool(this.store.project(t.projectId), { taskId: t.id }), this.handToCrewTool(this.store.project(t.projectId), { taskId: t.id })]),
    ];
  }

  /** App-managed background command tools: survive across turns and auto-wake the task on exit across all 5 engines. */
  private backgroundJobTools(t: Task): ToolSpec[] {
    return [
      {
        name: 'run_background',
        description:
          'Start a long-running shell command (builds, test suites, benchmarks, downloads) managed by the app. It keeps running after you end your turn, and when it exits the app automatically wakes you up with its exit code and output tail.' + shellNote(),
        shape: {
          command: z.string().describe('The shell command to run'),
          label: z.string().optional().describe('Short label shown in the UI pill, e.g. "iOS test suite"'),
          cwd: z.string().optional().describe('Subfolder relative to your working folder. Empty uses your working folder.'),
          max_minutes: z.number().optional().describe('How long it may run before you are asked whether it should go on. Default 120. Give more for a job meant to run long.'),
        },
        run: async (a) => {
          const command = String(a.command || '').trim();
          if (!command) return 'Pass a command to run.';
          const ok = await this.taskPermission(t, 'Bash', { command });
          if (!ok.allow) return 'Not allowed: ' + ok.message;
          const dir = a.cwd ? path.resolve(t.dir, String(a.cwd)) : t.dir;
          if (!this.writeRoots(t).some((r) => inside(r, dir)) && !inside(t.dir, dir)) {
            return 'Working directory must stay inside your task folder.';
          }
          const job = this.jobs.start({
            projectId: t.projectId,
            taskId: t.id,
            label: String(a.label || command.split('\n')[0].slice(0, 48)),
            command,
            cwd: dir,
            env: this.scratch.env(t.id),
            logDir: this.scratch.dir(t.id),
            maxMinutes: typeof a.max_minutes === 'number' ? a.max_minutes : undefined,
          });
          this.sawCheck(t, command, 'job:' + job.id);
          return `Started background job "${job.label}" (${job.id}). You can end your turn now — when it exits, the app will wake you up with its exit code and output tail. Full log: ${job.logPath}`;
        },
      },
      {
        name: 'check_job',
        description: 'Check status and recent output of a background job, or list all background jobs in this task.',
        shape: {
          job_id: z.string().optional().describe('Job id to inspect. Empty lists all jobs for this task.'),
          tail_lines: z.number().int().min(10).max(300).optional().describe('How many trailing log lines to return (default 80).'),
        },
        run: async (a) => {
          if (!a.job_id) {
            const list = this.jobs.list(t.id);
            if (!list.length) return 'No background jobs in this task.';
            return list
              .map((j) => `${j.id} · ${j.label} · ${j.status}${j.exitCode !== undefined && j.exitCode !== null ? ` (exit ${j.exitCode})` : ''}`)
              .join('\n');
          }
          const { job, text } = this.jobs.readLog(String(a.job_id), a.tail_lines ?? 80);
          if (job.taskId !== t.id) return 'That job belongs to another task.';
          const sec = Math.max(1, Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000));
          return `Job "${job.label}" (${job.id}) · ${job.status}${job.exitCode !== undefined && job.exitCode !== null ? ` (exit ${job.exitCode})` : ''} · ${sec}s\nLog: ${job.logPath}\n\n${text || '(no output yet)'}`;
        },
      },
      {
        name: 'stop_job',
        description: 'Stop a running background job in this task.',
        shape: { job_id: z.string() },
        run: async (a) => {
          const j = this.jobs.get(String(a.job_id));
          if (!j || j.taskId !== t.id) return 'No such background job in this task.';
          this.jobs.stop(j.id);
          return `Stopping "${j.label}" (${j.id}).`;
        },
      },
    ];
  }

  /** Called when an app-managed background job exits: posts a system line and wakes the task up with the result. */
  private onJobExit(job: BackgroundJob) {
    const t = this.data.tasks.find((x) => x.id === job.taskId);
    // A check run as a background job passed with exit code 0. A stopped one says nothing.
    if (job.status === 'stopped') this.checkCalls.delete('job:' + job.id);
    else this.checkEnded('job:' + job.id, job.status === 'done');
    if (!t) return;
    const sec = Math.max(1, Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000));
    const dur = sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;
    const outcome = job.status === 'done' ? 'passed' : job.status === 'stopped' ? 'stopped' : `failed (exit ${job.exitCode ?? '?'})`;
    this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: `Background job finished: ${job.label} · ${outcome} in ${dur}.` });
    if (job.status === 'stopped' || t.status === 'done') {
      // If the user stopped the job and no other jobs are running, clear the "Waiting on ..." line.
      if (!this.jobs.runningFor(t.id).length && t.status === 'working' && !t.busy) {
        this.setQuestion(t, { kind: 'error', text: `You stopped "${job.label}".`, options: ['Continue'] });
      }
      return;
    }
    let tail = job.tail || '';
    try {
      tail = this.jobs.readLog(job.id, 120).text;
    } catch {}
    const prompt =
      `[Background job "${job.label}" (${job.id}) finished: ${outcome} in ${dur}. Full log: ${job.logPath || '(none)'}]\n\n` +
      `Last lines of output:\n\`\`\`\n${tail || '(no output)'}\n\`\`\`\n\nCarry on from here.`;
    if (this.running(t)) {
      this.enqueuePrompt({ projectId: t.projectId, taskId: t.id, text: prompt, kind: 'next' });
    } else {
      t.question = undefined;
      t.status = 'working';
      this.store.changed();
      this.queueTurn(t, () => this.taskTurn(t, prompt));
    }
  }

  /**
   * Running jobs that printed nothing for a long time, or ran past their limit: the task is woken once to look, so
   * a hung job doesn't keep it "Waiting on…" for hours. Nothing is stopped here: the agent (or you) decides.
   */
  checkJobs(now = Date.now()) {
    for (const { job, why } of this.jobs.overdue(now, this.jobQuietMs)) {
      const t = this.data.tasks.find((x) => x.id === job.taskId);
      if (!t || t.status !== 'working') continue;
      const mins = (ms: number) => {
        const m = Math.max(1, Math.round(ms / 60_000));
        return m < 60 ? `${m} minutes` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
      };
      const said = why === 'late' ? `has run for ${mins(now - job.startedAt)}` : `has printed nothing for ${mins(now - (job.lastOutputAt || job.startedAt))}`;
      this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: `Background job "${job.label}" ${said}. Asked the task to look at it.` });
      let tail = job.tail || '';
      try {
        tail = this.jobs.readLog(job.id, 40).text;
      } catch {}
      const prompt =
        `[Background job "${job.label}" (${job.id}) is still running and ${said}. Full log: ${job.logPath || '(none)'}]\n\n` +
        `Last lines of output:\n\`\`\`\n${tail || '(no output)'}\n\`\`\`\n\n` +
        `Look at what it is waiting on. If it hangs or can never finish (it waits on something only the owner can do, say), stop it with stop_job and tell the owner what is needed. ` +
        `If it is fine, say in one short line what it waits on and end your turn: the app wakes you when it exits, and does not ask about this job again.`;
      if (this.running(t) || this.turnsLeft.has(t.id)) this.enqueuePrompt({ projectId: t.projectId, taskId: t.id, text: prompt, kind: 'next' });
      else this.queueTurn(t, () => this.taskTurn(t, prompt));
    }
  }

  /** A check-in on a task's own background work is due: wakes it to look, unless it moved on meanwhile. */
  private checkInDue(taskId: string, n: number, labels: string[]) {
    const t = this.data.tasks.find((x) => x.id === taskId);
    if (!t || t.status !== 'working' || t.question || this.running(t) || this.turnQueued(t)) {
      if (!t || t.status !== 'working') this.checkIns.cancel(taskId);
      return;
    }
    const of = this.checkIns.tryCount;
    this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: `Checking on its background work (${n} of ${of}).` });
    t.line = 'Checking on its background work…';
    this.store.changed();
    this.queueTurn(t, () => this.taskTurn(t, checkInPrompt(labels, n, of)));
  }

  /** Everything a turn could change: each repo's commit and uncommitted files, the files in the task folder, its pull requests. */
  private async lookOf(t: Task): Promise<string> {
    const repos = await Promise.all(t.worktrees.filter((w) => !w.merged).map((w) => snapshot(w.path)));
    const files = writtenFiles(t).map((f) => f.path + ':' + f.size);
    const prs = this.prsOf(t).map((r) => r.id + ':' + r.state);
    return JSON.stringify([repos, files, prs]);
  }

  /**
   * The task called finish (or stopped with a final reply). A task with work to merge is Ready until that work is
   * merged on the host or here. With nothing to merge (no repo, nothing_to_merge, no changes, or its changes already
   * in your folder) it is Done straight away, unless it said part of the work is missing, or it is still open for
   * you: it made files in its folder, you sent changes since it last finished, or you reopened it after it was
   * Resolved. Then it is Ready until you say done.
   */
  /**
   * Runs part of the app's own work for a task with a live line naming it ("Saving the work…"), so no step happens
   * silently. Nested steps show the innermost and put the outer one back after.
   */
  private async appStep<T>(t: Task, words: string, work: () => Promise<T>): Promise<T> {
    const was = t.appStep;
    t.appStep = words;
    this.store.changed();
    try {
      return await work();
    } finally {
      if (was) t.appStep = was;
      else delete t.appStep;
      this.store.changed();
    }
  }

  /** The app's last looks after a turn (git), shown as "Wrapping up" for a task with repo copies. */
  private wrapUp<T>(t: Task, work: () => Promise<T>): Promise<T> {
    return t.worktrees.some((w) => !w.inPlace && !w.removed && !w.merged) ? this.appStep(t, 'Wrapping up', work) : work();
  }

  /** A shell command or background job the task ran: kept as its latest check when it tests, typechecks, builds or lints. */
  private sawCheck(t: Task, command: string, id?: string) {
    const what = verifyCommand(command);
    if (!what) return;
    t.checked = { what, at: Date.now() };
    if (id) this.checkCalls.set(id, t.id + '\n' + t.checked.at);
    this.store.changed();
  }

  /** A check's command ended: its task's latest check says passed or failed, unless another check started since. */
  private checkEnded(id: string, ok: boolean) {
    const key = this.checkCalls.get(id);
    if (!key) return;
    this.checkCalls.delete(id);
    const [taskId, at] = key.split('\n');
    const t = this.data.tasks.find((x) => x.id === taskId);
    if (!t?.checked || String(t.checked.at) !== at) return;
    t.checked = { ...t.checked, ok };
    // It finished while the check still ran (a background job): the Ready card's line follows.
    if (t.report?.checked?.at === t.checked.at) t.report.checked = { ...t.checked };
    this.store.changed();
  }

  /**
   * Proof before done, by default: a task with no workflow that changed code in a repo, and ran no check since it last
   * finished, is asked once to run the project's checks. True when finish should say so instead of marking it Ready.
   */
  private async proofNudge(t: Task): Promise<boolean> {
    if (t.workflow || t.readOnly || !t.worktrees.length || this.proofAsked.has(t.id) || this.saidDone(t)) return false;
    if (t.checked && t.checked.at > (t.readyAt ?? 0)) return false;
    // Fixing failed CI (autofix): CI running again on the push is the proof.
    if (this.prsOf(t).some((r) => r.autofix)) return false;
    if (!(await this.changedCode(t))) return false;
    this.proofAsked.add(t.id);
    this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: PROOF_ASKED });
    return true;
  }

  /** The task changed code (not only docs or pictures) in one of its repos, committed or not. */
  private async changedCode(t: Task): Promise<boolean> {
    for (const w of t.worktrees) {
      if (w.removed || w.merged) continue;
      try {
        const base = w.inPlace ? w.baseCommit : await forkPoint(w.path, w.baseBranch, w.baseCommit);
        if ((await workingChanges(w.path, base)).some((f) => isCodePath(f.path))) return true;
      } catch {
        // A copy git can't read says nothing either way: no nudge for it.
      }
    }
    return false;
  }

  private async markReady(t: Task, summary: string, notes: (string | { text?: string; path?: string })[], incomplete?: string, nothingToMerge = false, steps?: unknown, quiet = false, resolve = false) {
    // When it finished before: the owner's messages since then are change notes on that work.
    const before = t.readyAt;
    // A new round of work may be asked to check again; the check run in this one goes on the Ready card.
    this.proofAsked.delete(t.id);
    const checked = t.checked && t.checked.at > (before ?? 0) && t.worktrees.length ? t.checked : undefined;
    let files = 0;
    const changed: { w: Worktree; files: ReviewFile[] }[] = [];
    // Each part of settling shows as the task's live line, so you see what the app does before it says Ready.
    const repos = t.worktrees.some((w) => !w.inPlace && !w.removed);
    const step = <T,>(words: string, work: () => Promise<T>) => (repos ? this.appStep(t, words, work) : work());
    await step('Saving the work', async () => {
      for (const w of t.worktrees) {
        await saveWork(w, t.title, () => this.whoOf(t.projectId));
        const list = await changedFiles(w).catch(() => []);
        files += list.length;
        if (list.length) changed.push({ w, files: list });
      }
    });
    const folders = this.store.project(t.projectId).folders;
    const hosted = t.worktrees.some((w) => (folders.find((f) => f.path === w.folderPath)?.host || 'none') !== 'none');
    const livePrs = () => this.prsOf(t).filter((r) => r.state === 'open' && r.number);
    const checkHost = async () => {
      await this.linkPrs(t).catch(() => undefined);
      // The agent may have pushed to, or merged, its pull request itself (git push, gh pr merge): ask the host now, so
      // what follows (Done, the next steps) goes by what is really there.
      await pool(livePrs(), IN_FLIGHT, (r) => this.checkPr(r, false, true).catch(() => undefined));
    };
    if (hosted || livePrs().length) await step(livePrs().length === 1 ? `Checking pull request #${livePrs()[0].number}` : 'Checking pull requests', checkHost);
    else await checkHost();
    t.summary = summary.trim();
    const hasPr = this.prsOf(t).some((r) => r.state !== 'closed');
    // Something to look at, not a change: the agent says so, and all it did in your repos was add new files.
    // Those files are the output, so they're copied into the task's folder (they stay after the copy goes) and there is nothing to merge.
    // Marked done after it copied out such files before: they are still the output, not a change.
    const outputs = (nothingToMerge || (resolve && !!t.report?.addedToRepo)) && files > 0 && !hasPr && (await onlyAdded(changed));
    let copied = 0;
    if (outputs) {
      copied = copyOutputs(t, changed);
      files = 0;
    }
    t.hasChanges = files > 0 || hasPr;
    const left = outputs ? { prs: [], repos: [] } : await step(t.status === 'ready' || t.status === 'done' ? 'Wrapping up' : 'Marking it ready', () => this.unmerged(t));
    const toMerge = left.prs.length > 0 || left.repos.length > 0;
    const made = writtenFiles(t);
    // Nothing to merge, but not finished for the owner either: files it made for them to look at or keep, or work
    // they are still sending changes on. It stays Ready (with steps to go on) until they say it's done.
    const open = !toMerge && !incomplete?.trim() && !resolve && !this.saidDone(t) && !t.routineId && (made.length > 0 || this.ownerSince(t, before) || !!t.reopenedAt);
    const done = !toMerge && !incomplete?.trim() && !open;
    t.readyAt = Date.now();
    t.question = undefined;
    t.updatedAt = Date.now();
    const kept = notes.map((x) => (typeof x === 'string' ? { text: x } : { text: String(x?.text || ''), path: x?.path })).filter((x) => x.text.trim());
    t.report = { files: made, notes: kept.length, ...(incomplete?.trim() ? { incomplete: incomplete.trim() } : {}), ...(copied ? { addedToRepo: copied } : {}), ...(checked && t.hasChanges ? { checked: { ...checked } } : {}) };
    t.nextSteps = open ? this.openSteps(t, steps, made.length > 0) : this.checkSteps(t, steps, left, done || nothingToMerge);
    if (!t.nextSteps.length) delete t.nextSteps;
    const p = this.store.project(t.projectId);
    const told = this.crewNews(t, 'done', t.summary || incomplete || '');
    for (const n of kept) {
      // Kept by themselves, marked New in Memory, in the file the task named (made if new). The same words twice aren't saved again.
      if (this.memory.same(t.projectId, n.text)) continue;
      const path = cleanPath(n.path) || undefined;
      try {
        this.memory.save(p, { text: n.text, path, summary: path ? titleFromPath(path) : undefined, source: 'From ' + t.title + ', ' + day(), unseen: true });
      } catch {
        this.memory.save(p, { text: n.text, source: 'From ' + t.title + ', ' + day(), unseen: true });
      }
    }
    if (done && (t.routineId || resolve || this.saidDone(t))) {
      // A routine run, or you (or the agent, asked by you) said it's done: nothing to merge, so it resolves now.
      this.markDone(t, t.summary || 'Finished', true, quiet);
      return;
    }
    if (done) {
      // Finished with nothing to merge: it stays Ready so you can find it and follow up, and resolves after its quiet days.
      // Its pull request was already merged (the agent merged it itself, e.g. with gh): that counts as merged.
      t.settled = { kind: this.prsOf(t).some((r) => r.state === 'merged') ? 'merged' : 'finished', at: Date.now() };
      this.tidyCopies(t);
    } else delete t.settled;
    t.status = 'ready';
    const said = replyText(t.summary);
    t.line = files ? `${files} ${files === 1 ? 'file' : 'files'} changed. ${said}` : said;
    if (t.routineId) this.routines.recordFinished(t.routineId, t.id, 'ready', said);
    p.pending.push(`Task "${t.title}" (${t.id}) is ready: ${replyText(t.summary)}${told ? TOLD : ''}`);
    this.touch(p, t.title + ' is ready', t);
    this.store.changed();
    this.checkScheduled();
    if (t.inPlace) this.startWaiting();
    this.handProgress(t);
  }

  /**
   * What of a task's work isn't merged yet: open pull requests, and repos with changes on their branch that no open or
   * merged pull request carries. A pull request carries a repo when it is from the branch the copy is on now, and
   * merged means what the host says, so a squash merge (its commits never reach the base) counts too. With
   * closedDrops, a repo whose pull request was closed counts as dropped. A task working straight in your folder has
   * its changes there already.
   */
  private async unmerged(t: Task, closedDrops = false): Promise<{ prs: PullRequest[]; repos: Worktree[] }> {
    const prs = this.prsOf(t);
    const open = prs.filter((r) => r.state === 'open' || r.state === 'untracked');
    const repos: Worktree[] = [];
    for (const w of t.worktrees) {
      if (w.merged || w.inPlace) continue;
      const branch = await this.branchOf(t, w);
      if (prs.some((r) => r.folderName === w.folderName && (!r.branch || r.branch === branch) && (r.state !== 'closed' || closedDrops))) continue;
      if ((await changedFiles(w).catch(() => [])).length) repos.push(w);
    }
    return { prs: open, repos };
  }

  /** The pull requests a task tracks: the ones it opened or found, and ones it pushed to that another task opened. */
  private prsOf(t: Task): PullRequest[] {
    return this.data.prs.filter((r) => prOfTask(r, t.id));
  }

  /**
   * The branch a task's copy is on. The agent may have switched (to its own type/slug name, or to another task's
   * branch), so a live copy is asked and w.branch kept up to date; a removed copy keeps the branch it was on.
   */
  private async branchOf(t: Task, w: Worktree): Promise<string> {
    if (!w.inPlace && !w.removed && !w.merged) {
      const now = await headBranch(w.path);
      if (now && now !== (w.branch || t.branch)) {
        w.branch = now;
        this.store.changed();
      }
    }
    return w.branch || t.branch;
  }

  /**
   * The agent's next steps, checked against what is really there: merge needs something to merge, open_pr needs
   * a repo with changes and no pull request open for it. A step that only reads like one ("Open a pull request"
   * with another action) is checked the same. The first one left is the recommendation. A Ready code task with
   * none left gets one step from the app: Merge PR #n, or Open a pull request. Nothing to ship (no changes, or
   * the agent said nothing_to_merge; done is true for both) means no pull request or merge steps at all.
   */
  private checkSteps(t: Task, raw: unknown, left: { prs: PullRequest[]; repos: Worktree[] }, done: boolean, prOk?: boolean): NextStep[] {
    const hosted = (w: Worktree) => this.hosted(t, w);
    const canMerge = !done && (left.prs.length > 0 || left.repos.length > 0);
    // The brief or the owner said no pull request: none is offered, whatever the agent suggests.
    const noPr = this.noPr(t);
    const canPr = prOk ?? (!done && !noPr && left.repos.some(hosted));
    const out: NextStep[] = [];
    for (const s of Array.isArray(raw) ? raw.slice(0, 3) : []) {
      const label = String(s?.label || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!label || out.some((x) => x.label.toLowerCase() === label.toLowerCase())) continue;
      const action = s?.action === 'merge' || s?.action === 'open_pr' ? s.action : stepAction(label);
      if (action === 'merge' && !canMerge) continue;
      if (action === 'open_pr' && !canPr) continue;
      // "Merge PR #1" or "Review PR #1" for one that is merged or closed already, whatever the agent thought.
      if (namesGonePr(label, this.prsOf(t))) continue;
      const line = String(s?.line || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      out.push({ label, ...(line ? { line } : {}) });
    }
    if (!out.length && !done && t.worktrees.some((w) => !w.inPlace) && canMerge) {
      const pr = left.prs.find((r) => r.state === 'open' && r.number);
      if (pr) out.push({ label: `Merge PR #${pr.number}`, line: 'Merges it on ' + (pr.host === 'bitbucket' ? 'Bitbucket' : 'GitHub') + '. The task is Resolved after.' });
      // Only for a repo whose changes no pull request carries yet, or one pushed but never opened on the host.
      else if (canPr || (!noPr && left.prs.some((r) => r.state === 'untracked'))) out.push({ label: 'Open a pull request', line: 'Pushes the branch and opens one for review.' });
      else if (left.repos.length && !left.repos.some(hosted)) out.push({ label: 'Merge into ' + (left.repos[0]?.baseBranch || 'main'), line: "Merges it into your folder's branch. The task is Resolved after." });
    }
    if (out.length) out[0].recommended = true;
    return out;
  }

  /**
   * A Ready task's next steps after its pull requests changed on the host (merged or closed, or found merged): steps
   * to merge with nothing left to merge, to open a pull request for work one already carries, or naming a pull
   * request that is merged or closed, go. Only removes: the agent's other steps stay as they were.
   */
  private async pruneSteps(t: Task): Promise<void> {
    if (t.status !== 'ready' || !t.nextSteps?.length) return;
    if (!t.nextSteps.some((s) => stepAction(s.label) || /#\d/.test(s.label))) return;
    const left = await this.unmerged(t);
    const prs = this.prsOf(t);
    const canMerge = left.prs.length > 0 || left.repos.length > 0;
    const kept = t.nextSteps.filter((s) => {
      const a = stepAction(s.label);
      if (a === 'merge' && !canMerge) return false;
      if (a === 'open_pr' && prs.length && !left.repos.length && !left.prs.some((r) => r.state === 'untracked')) return false;
      return !namesGonePr(s.label, prs);
    });
    if (kept.length === t.nextSteps.length) return;
    if (kept.length && !kept.some((s) => s.recommended)) kept[0].recommended = true;
    if (kept.length) t.nextSteps = kept;
    else delete t.nextSteps;
    this.store.changed();
  }

  /** A repo on GitHub or Bitbucket, where a pull request can go. */
  private hosted(t: Task, w: Worktree): boolean {
    return !['none', 'other', undefined].includes(this.store.project(t.projectId).folders.find((f) => f.path === w.folderPath)?.host);
  }

  /** The brief or the owner said no pull request. */
  private noPr(t: Task): boolean {
    return noPrWanted([t.brief, ...this.data.messages.filter((m) => m.taskId === t.id && m.role === 'user').map((m) => m.text)]);
  }

  /** The owner wrote to the task since it last finished (at): change notes on that work, so it isn't over. */
  private ownerSince(t: Task, at: number | undefined): boolean {
    return at !== undefined && this.data.messages.some((m) => m.taskId === t.id && m.role === 'user' && m.at > at);
  }

  /** The owner's latest message to the task says it's done (the Mark it done step, or the same in their words). */
  private saidDone(t: Task): boolean {
    const m = this.data.messages.filter((x) => x.taskId === t.id && x.role === 'user').at(-1);
    return !!m && saysDone(m.text);
  }

  /**
   * Steps for a task that stays Ready with nothing to merge: the agent's own (a pull request only when its files
   * could go to a hosted repo), else the app's: put the files in a repo, save them to Downloads. Mark it done always
   * comes last when there is room, so closing it is one tap. Going on needs no step: the owner just writes.
   */
  private openSteps(t: Task, raw: unknown, made: boolean): NextStep[] {
    const repo = made && !this.noPr(t) ? t.worktrees.find((w) => !w.inPlace && !w.removed && !w.merged && this.hosted(t, w)) : undefined;
    const out = this.checkSteps(t, raw, { prs: [], repos: [] }, true, !!repo);
    if (!out.length) {
      if (repo) out.push({ label: `Add the files to ${repo.folderName}`, line: 'Puts them on a branch and opens a pull request.' });
      if (made) out.push({ label: 'Save the files to Downloads', line: 'Copies them to your Downloads folder.' });
    }
    if (out.length < 3 && !out.some((s) => /\b(done|resolved?|close)\b/i.test(s.label))) out.push(MARK_DONE(made));
    out.forEach((s, i) => (i === 0 ? (s.recommended = true) : delete s.recommended));
    return out;
  }

  /** My browser sites the owner allowed for one task only ("Just this task"), by task id. */
  private taskSites = new Map<string, Set<string>>();

  /**
   * My browser carries the owner's sign-ins, so a crew member asks the first time it uses each site:
   * before an action, the site it would act on (where an open_url goes, or the page it is on) must be
   * on the crew member's allowed list. The lead can't stop for a card, so it only gets allowed sites.
   */
  private browserGate(p: Project, t: Task | null, c: ComputerTarget): ComputerTarget {
    // Ego mode drives Ego Lite through its own CLI, which Surfers can't see into: no per-site ask (Settings says so).
    if (!c.myBrowser || c.egoTools) return c;
    const check = async (site: string) => {
      if (!site) return;
      const now = this.store.project(p.id) || p;
      if (siteAllowed(site, now.browserSites) || (t && this.taskSites.get(t.id)?.has(site))) return;
      if (!t) throw new Error(`${site} isn't allowed for ${now.name} in My browser yet. Start a task for it: the owner is asked there.`);
      const allow = `Allow ${site}`;
      const answer = await this.ask(t, {
        kind: 'question',
        text: `Use ${site} in My browser? ${now.name} would use your sign-in there, for: ${t.title}`,
        options: [allow, 'Just this task', 'No'],
      });
      if (answer === allow) {
        const fresh = this.store.project(p.id);
        if (fresh) await this.updateProject(fresh.id, { browserSites: [...(fresh.browserSites || []), site] });
      } else if (answer === 'Just this task') {
        this.taskSites.set(t.id, new Set([...(this.taskSites.get(t.id) || []), site]));
      } else {
        throw new Error(`The owner said no to ${site} in My browser. Don't use that site; tell the owner what you needed it for.`);
      }
    };
    const sitesOf = (a: ComputerAction): string[] =>
      a.action === 'open_url' ? [siteOf(String(a.url || ''))] : a.action === 'batch' && Array.isArray(a.steps) ? a.steps.flatMap(sitesOf) : [];
    return {
      ...c,
      act: async (a) => {
        // Where it is now (unless it's about to go somewhere else first), then everywhere it would open.
        const opens = sitesOf(a);
        if (!(a.action === 'open_url' || (a.action === 'batch' && a.steps?.[0]?.action === 'open_url'))) await check(siteOf((await c.currentUrl?.().catch(() => '')) || ''));
        for (const site of opens) await check(site);
        return c.act(a);
      },
    };
  }

  private ask(t: Task, q: Omit<Question, 'id'>): Promise<string> {
    const question = this.setQuestion(t, q);
    const p = this.store.project(t.projectId);
    this.touch(p, q.text, t);
    return new Promise((resolve) => this.waiters.set(t.id, { questionId: question.id, resolve }));
  }

  /**
   * Nobody takes the answer any more: the turn that asked is over, or its call to the app dropped (a CLI gives up on
   * a tool call it hears nothing from). Left registered, the waiter would swallow your next message as the answer
   * and leave the task "Working" with nothing running. A question in words stays open: answering it starts a turn.
   * An OK for a command goes with the call that wanted it.
   */
  private dropWaiter(t: Task, turnOver = false) {
    const w = this.waiters.get(t.id);
    if (w) {
      this.waiters.delete(t.id);
      if (t.question?.id === w.questionId && t.question.kind !== 'question') {
        t.question = undefined;
        if (t.status === 'needs') t.status = 'working';
      }
      w.resolve(NO_ANSWER);
      this.store.changed();
    }
    // It asked, heard nothing, and finished anyway: the question is over with the turn.
    if (turnOver && t.question?.kind === 'question' && t.status !== 'needs') t.question = undefined;
  }

  private setQuestion(t: Task, q: Omit<Question, 'id'>): Question {
    const question = { ...q, id: newId('q') };
    t.question = question;
    t.status = 'needs';
    t.line = q.kind === 'permission' ? 'Wants to run a command.' : replyText(q.text);
    t.updatedAt = Date.now();
    if (q.kind === 'error' && t.routineId && !this.halted.has(t.id) && !q.text.startsWith('You stopped')) {
      this.routines.recordFinished(t.routineId, t.id, 'failed', undefined, replyText(q.text));
    }
    // A question for you in words, a form or a sign-in: the crew says so in its chat. Command checks and errors stay on the task's row.
    if (q.kind === 'question' || q.kind === 'form' || q.kind === 'computer') this.crewNews(t, 'ask', q.text, question.id);
    this.store.changed();
    return question;
  }

  /** The app's own rules for a task's tool call. Undefined means they don't decide: you get asked, or in Auto mode the check model decides. */
  private taskRule(t: Task, name: string, input: Record<string, unknown>): PreCheck {
    if (WRITE_TOOLS.includes(name)) {
      const file = String(input.file_path || input.notebook_path || '');
      if (!file) return { decision: 'deny', message: 'Say which file to change.' };
      const abs = path.resolve(t.dir, file);
      if (this.writeRoots(t).some((r) => inside(r, abs))) return { decision: 'allow' };
      // The owner's own folders change through the task's copy, merged when they're ready.
      if (!t.inPlace && this.store.project(t.projectId).folders.some((f) => inside(f.path, abs))) return { decision: 'deny', message: "Only files inside this task's working folder can change." };
      // Anywhere else asks the owner, in every mode; an earlier "Allow for this task" for that folder covers it.
      return this.privacyHit(t, name, input) ? { decision: 'ask' } : { decision: 'allow' };
    }
    // Going into a folder macOS guards, or changing or running something outside the given folders, asks the owner
    // in every mode, so macOS never pops up unasked and the owner sees where and why.
    const p = this.store.project(t.projectId);
    // Ego Lite's own tools: its everyday calls run without a card in Ego mode, and never while the mode is off
    // (Ego's skill tells agents to prefer it over everything else, so crew reach for it on their own).
    if (egoSkill(name, input)) return this.egoMode(p) ? { decision: 'allow' } : { decision: 'deny', message: EGO_OFF };
    const ego = name === 'Bash' ? egoCalls(String(input.command || '')) : undefined;
    if (ego?.uses && !this.egoMode(p)) return { decision: 'deny', message: EGO_OFF };
    if (ego?.uses) {
      // A new Task Space carries the crew member's name, so the owner sees whose it is (in Ego Lite and in Surfers).
      const bad = misnamedSpaces(String(input.command || ''), p.name)[0];
      if (bad) return { decision: 'deny', message: `Name the Task Space "${bad.want}" instead of "${bad.name}": every Task Space you open starts with "${spacePrefix(p.name)}", so the owner can tell it's yours. To continue a Space you already have, use its numeric id.` };
      // Driving Ego Lite counts as using its computer: the screen shows Working and "Using Ego Lite".
      t.computerAt = Date.now();
      this.egoSeen.set(p.id, Date.now());
    }
    if (this.privacyHit(t, name, input)) return { decision: 'ask' };
    if (READ_TOOLS.includes(name)) return { decision: 'allow' };
    if (name === 'Bash') {
      const command = String(input.command || '');
      const yours = this.touchesYourFolder(t, command);
      if (yours) return { decision: 'deny', message: `That command names the owner's own folder ${yours}. Work only in your copy (${t.worktrees.map((w) => w.path).join(', ')}); the owner merges when ready.` };
      const bad = branchesMadeBy(command).find((b) => !validBranch(b));
      if (bad) return { decision: 'deny', message: branchRuleMessage(bad, t.branch || 'your branch') };
      if (ego?.only && !t.readOnly) return { decision: 'allow' };
      // Its own temporary files: never asks, in any mode.
      if (scratchOnly(command, this.taskPaths(t))) return { decision: 'allow' };
      // Can't be undone: asks in every mode, even after Allow for this task.
      if (riskOf(command, this.taskPaths(t))) return { decision: 'ask' };
      const mode = t.readOnly ? 'safe' : p.commands || DEFAULT_COMMANDS;
      if (t.allowShell || mode === 'all') return { decision: 'allow' };
      return checkCommand(command, p.allowCommands, mode !== 'ask').safe ? { decision: 'allow' } : undefined;
    }
    if (t.allowedTools?.includes(name)) return { decision: 'allow' };
    const m = this.mcp?.ruleFor(p, 'task', name);
    if (m?.rule === 'allow') return { decision: 'allow' };
    if (m?.rule === 'block') return { decision: 'deny', message: `${m.tool} is blocked in Settings.` };
    if (m?.rule === 'ask') return { decision: 'ask' };
    return !t.readOnly && (p.commands || DEFAULT_COMMANDS) === 'all' ? { decision: 'allow' } : undefined;
  }

  private async taskPermission(t: Task, name: string, input: Record<string, unknown>): Promise<Permission> {
    const rule = this.taskRule(t, name, input);
    if (rule?.decision === 'allow') return { allow: true };
    if (rule?.decision === 'deny') return { allow: false, message: rule.message };
    const p = this.store.project(t.projectId);
    const priv = rule?.decision === 'ask' ? this.privacyHit(t, name, input) : undefined;
    if (priv) {
      const answer = await this.ask(t, { kind: 'permission', text: privacyQuestion(priv, typeof input.description === 'string' ? input.description : undefined), options: [ALLOW_FOR_TASK, 'Deny'], detail: name === 'Bash' ? String(input.command || '') : name + ' ' + JSON.stringify(input).slice(0, 300) });
      if (answer.startsWith(OWNER_REPLY_PREFIX)) return { allow: false, message: 'The owner did not allow that and replied instead: ' + answer.slice(OWNER_REPLY_PREFIX.length) };
      if (answer !== ALLOW_FOR_TASK) return { allow: false, message: privacyRefusal(priv) };
      const ok = this.privacyAllowed.get(t.id) || new Set<string>();
      ok.add(priv.label);
      this.privacyAllowed.set(t.id, ok);
      // That answer covers the call itself; the app's other rules still apply, and a risky command still asks.
      const rest = this.taskRule(t, name, input);
      if (rest?.decision === 'deny') return { allow: false, message: rest.message };
      if (name !== 'Bash' || !riskOf(String(input.command || ''), this.taskPaths(t))) return { allow: true };
    }
    if (name === 'Bash') {
      const command = String(input.command || '');
      const risky = riskOf(command, this.taskPaths(t));
      if (risky) {
        const answer = await this.ask(t, { kind: 'permission', text: risky.text, options: ['Allow', 'Deny'], detail: risky.detail || command });
        if (answer.startsWith(OWNER_REPLY_PREFIX)) return { allow: false, message: 'The owner did not allow that and replied instead: ' + answer.slice(OWNER_REPLY_PREFIX.length) };
        return answer === 'Allow' ? { allow: true } : { allow: false, message: 'The owner said no.' };
      }
      const suggest = checkCommand(command, p.allowCommands, (p.commands || DEFAULT_COMMANDS) !== 'ask').suggest;
      const always = suggest ? 'Always allow ' + suggest : '';
      const answer = await this.ask(t, { kind: 'permission', text: 'Run this command?', options: ['Allow', ...(always ? [always] : []), 'Deny'], detail: command });
      if (answer.startsWith(OWNER_REPLY_PREFIX)) return { allow: false, message: 'The owner did not allow that and replied instead: ' + answer.slice(OWNER_REPLY_PREFIX.length) };
      if (always && answer === always) {
        p.allowCommands = [...new Set([...(p.allowCommands || []), suggest!])];
        this.store.changed();
        return { allow: true };
      }
      return answer === 'Allow' ? { allow: true } : { allow: false, message: 'The owner said no.' };
    }
    const m = this.mcp?.ruleFor(p, 'task', name);
    const label = m ? `${m.server.name}: ${m.tool}` : name;
    const detail = label + ' ' + JSON.stringify(input).slice(0, 300);
    const answer = await this.ask(t, { kind: 'permission', text: 'Use ' + label + '?', options: ['Allow', 'Allow for this task', 'Deny'], detail });
    if (answer.startsWith(OWNER_REPLY_PREFIX)) return { allow: false, message: 'The owner did not allow that and replied instead: ' + answer.slice(OWNER_REPLY_PREFIX.length) };
    if (answer === 'Allow for this task') {
      (t.allowedTools ||= []).push(name);
      return { allow: true };
    }
    return answer === 'Allow' ? { allow: true } : { allow: false, message: 'The owner said no.' };
  }

  answer(taskId: string, questionId: string, answer: string, files: AttachedFile[] = []): void {
    const t = this.store.task(taskId);
    if (!t.question || t.question.id !== questionId) throw new HttpError(409, 'That question was already answered');
    const q = t.question;
    t.question = undefined;
    t.status = 'working';
    t.line = 'Back to work.';
    const w = this.waiters.get(taskId);
    const liveWaiter = !!(w && w.questionId === questionId);
    // A step question nobody waits for any more (it stopped partway, or the app was closed): skipping happens here.
    const skip = q.step && answer === SKIP_STEP && !liveWaiter;
    const next = skip && t.workflow ? advance(t.workflow, 'skipped') : undefined;
    const msg = q.kind !== 'permission' ? this.addMessage({ projectId: t.projectId, taskId, role: 'user', text: answer, delivery: liveWaiter ? 'read' : 'queued', ...attachedTo(files) }) : undefined;
    this.store.changed();
    if (liveWaiter && w) {
      this.waiters.delete(taskId);
      w.resolve(answer + attachmentNote(files));
      return;
    }
    if (q.step && skip) {
      const done = !next;
      this.queueTurn(t, () => this.taskTurn(t, done ? 'The owner skipped that step. Every step of the workflow is now finished: call finish.' : `The owner skipped that step. Carry on with ${stepLabel(t.workflow!, next!)}.`, [], msg ? [msg] : []));
      return;
    }
    if (q.kind === 'error') {
      // What you sent it while it worked was held when the app closed. Continue means carry on, so those go next:
      // left paused, they sat unsent on the task long after, and you never heard back.
      if (/^The app was closed/.test(q.text)) {
        for (const x of this.data.queued || []) if (x.kind === 'next' && x.paused && x.projectId === t.projectId && x.taskId === t.id) x.paused = false;
      }
      const prompt = /^The app was closed/.test(q.text) ? 'The app was closed partway through your last turn, so it stopped. Continue where you stopped.' : q.text.startsWith(NO_OPTIONS_CARD) ? NO_OPTIONS_PROMPT : 'Continue where you stopped.';
      this.queueTurn(t, () => this.taskTurn(t, prompt, [], msg ? [msg] : []));
    } else if (q.kind === 'question' && q.talkId) {
      // The OK to hand work to another crew, after the turn that asked it ended: the app does what the owner said.
      const card = this.handCard(q.talkId);
      const said = card ? this.decideHand(card, saysYes(answer)) : 'That hand-over is gone.';
      this.queueTurn(t, () => this.taskTurn(t, `Earlier you asked the owner's OK to hand work to the crew. That turn ended before the answer came. ${said}`, files, msg ? [msg] : []));
    } else if (q.kind === 'question') {
      // Nobody is waiting for this answer (the app was closed after the task asked, or the call that asked dropped):
      // it starts a new turn instead.
      this.queueTurn(t, () => this.taskTurn(t, `Earlier you asked the owner: "${q.text}". That turn ended before the answer came. Their answer: ${answer}${attachmentNote(files)}\nCarry on from there.`, files, msg ? [msg] : []));
    }
  }

  sendTask(taskId: string, text: string, from?: string, attachments?: unknown, opts?: { mode?: 'queue' | 'interrupt'; idempotencyKey?: string }): void {
    const t = this.store.task(taskId);
    const files = this.files.resolve(t.projectId, attachments);
    if (!text.trim() && !files.length) throw new HttpError(400, 'Type a message first');
    if (this.seenIdempotencyKey(opts?.idempotencyKey)) return;
    const displayText = from ? from + ': ' + text : text;
    const w = this.waiters.get(taskId);
    if (w && t.question?.kind === 'question') {
      // An answer goes back as the question's result, so files are passed by path only.
      this.answer(taskId, t.question.id, text, files);
      return;
    }
    if (w && t.question?.kind === 'permission') {
      // Owner typed a reply instead of tapping Allow/Deny: deny the pending tool and pass their message straight to the agent.
      t.question = undefined;
      t.status = 'working';
      t.line = 'Back to work.';
      this.addMessage({ projectId: t.projectId, taskId, role: 'user', text: displayText, delivery: 'read', ...attachedTo(files) });
      this.waiters.delete(taskId);
      this.store.changed();
      w.resolve(OWNER_REPLY_PREFIX + text + attachmentNote(files));
      return;
    }
    if (this.running(t)) {
      if (opts?.mode === 'interrupt') {
        this.interjectTask(t, displayText, files);
        return;
      }
      this.enqueuePrompt({ projectId: t.projectId, taskId: t.id, text: displayText, ...attachedTo(files), kind: 'next', ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}) });
      return;
    }
    const msg = this.addMessage({ projectId: t.projectId, taskId, role: 'user', text: displayText, delivery: 'queued', ...attachedTo(files) });
    if (t.settled && t.status === 'ready' && !files.length && saysDone(text)) {
      // Mark it done on a merged or finished task: nothing for the agent to do, so it resolves without a turn.
      msg.delivery = 'read';
      this.markDone(t, (t.line || '').replace(/[.!]+$/, '').trim() || 'Marked resolved', true);
      return;
    }
    this.resumeTask(t, text, files, [msg]);
  }

  /**
   * A task that isn't running takes a new turn on text: a Ready or Resolved one gets its copy back first, as when you
   * write to it. msgs are the chat messages that turn delivers.
   */
  private resumeTask(t: Task, text: string, files: AttachedFile[], msgs: Message[]) {
    const w = this.waiters.get(t.id);
    if (t.settled && t.status === 'ready') {
      // A follow-up on merged or finished work: its copy comes back (a new branch from the latest base when its work
      // was merged) and the same session carries on. Only a question brings it back to how it was (backToReady).
      this.askedAfterReady.set(t.id, { status: 'ready', line: t.line, settled: t.settled, reopenedAt: t.reopenedAt });
      delete t.settled;
      t.question = undefined;
      t.status = 'working';
      t.updatedAt = Date.now();
      this.store.changed();
      this.queueTurn(t, async () => {
        const note = await this.reopen(t, true);
        await this.taskTurn(t, note + text + attachmentNote(files), files, msgs);
      });
      return;
    }
    if (t.status === 'done') {
      // Writing to a Done task reopens it: its copy comes back and the same session carries on.
      this.askedAfterReady.set(t.id, { status: 'done', line: t.line });
      t.question = undefined;
      t.status = 'working';
      t.line = 'Reopened.';
      t.updatedAt = Date.now();
      const p = this.store.project(t.projectId);
      p.pending.push(`Task "${t.title}" (${t.id}) was reopened.`);
      this.touch(p, t.title + ' was reopened', t);
      this.store.changed();
      this.queueTurn(t, async () => {
        const note = await this.reopen(t);
        await this.taskTurn(t, note + text + attachmentNote(files), files, msgs);
      });
      return;
    }
    // An error, or a question nobody waits for any more (the app was closed after it was asked), is over once you write.
    if (t.question?.kind === 'error' || (t.question && t.question.kind !== 'form' && !w)) t.question = undefined;
    if (t.status === 'ready') this.askedAfterReady.set(t.id, { status: 'ready', line: t.line });
    // A form you haven't sent stays open, so the task still needs you.
    if (t.question?.kind !== 'form') t.status = 'working';
    this.store.changed();
    this.queueTurn(t, () => this.taskTurn(t, text + attachmentNote(files), files, msgs));
  }

  /**
   * Brings a Done task's copies back before its next turn. A branch that still exists and wasn't merged is used
   * again; when its work was merged (or the branch is gone), a new branch <old>-2, -3… starts from the latest base.
   * Returns what the agent is told before the owner's message.
   */
  private async reopen(t: Task, settled = false): Promise<string> {
    // It stays open from now until you close it (markDone clears this).
    t.reopenedAt = Date.now();
    delete t.autoResolved;
    fs.mkdirSync(t.dir, { recursive: true });
    const p = this.store.project(t.projectId);
    const lines: string[] = [];
    let made: { branch: string; base: string } | undefined;
    for (const w of t.worktrees) {
      if (w.inPlace) {
        const link = path.join(t.dir, w.folderName);
        if (!fs.existsSync(link)) linkDir(w.path, link);
        continue;
      }
      if (!w.removed && !w.merged && fs.existsSync(w.path) && ownsGit(w.path)) continue;
      const old = w.branch || t.branch;
      const exists = await branchExists(w.folderPath, old);
      const prMerged = this.prsOf(t).some((r) => r.folderName === w.folderName && r.state === 'merged' && (!r.branch || r.branch === old));
      const inBase = exists && (await isAncestor(w.folderPath, old, w.baseBranch));
      const hadWork = exists ? (await git(w.folderPath, ['rev-parse', old]).catch(() => '')).trim() !== w.baseCommit : t.hasChanges !== false;
      const merged = w.merged || prMerged || (hadWork && (inBase || !exists));
      try {
        if (!merged && exists) {
          w.path = copyPath(w.folderPath, old);
          clearLeftover(w.path);
          await addWorktreeOn(w.folderPath, w.path, old);
          lines.push(`${w.folderName}/ is your copy again (a git worktree at ${w.path}), on your branch ${old} as you left it.`);
        } else {
          const branch = merged ? await this.nextBranch(t, w) : old;
          w.path = copyPath(w.folderPath, branch);
          clearLeftover(w.path);
          const base = await addWorktreeFrom(w.folderPath, w.path, branch, w.baseBranch);
          Object.assign(w, base);
          w.branch = branch;
          if (merged) {
            made ||= { branch, base: w.baseBranch };
            lines.push(`${w.folderName}/ is a new copy (a git worktree at ${w.path}) on a new branch ${branch}, made from the latest ${w.baseBranch}. Your earlier work is already merged into ${w.baseBranch}, so it is in there; open a new pull request for anything new.`);
          } else lines.push(`${w.folderName}/ is your copy again (a git worktree at ${w.path}), on ${branch}, made from the latest ${w.baseBranch}.`);
        }
      } catch (e) {
        lines.push(`${w.folderName} could not get its copy back: ${(e as Error).message}`);
        continue;
      }
      w.removed = false;
      w.merged = false;
      delete w.changed;
      this.changedFull.delete(w.path);
      const link = path.join(t.dir, w.folderName);
      if (!isLink(link)) linkDir(w.path, link);
    }
    if (!settled || made) this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: (settled ? 'Picked up again' : 'Reopened') + (made ? ` · new branch ${made.branch} from ${made.base}` : '') });
    this.store.changed();
    if (t.worktrees.some((w) => !w.inPlace && !w.removed)) await this.prepareCopies(t);
    return `[The owner ${settled ? 'wrote to this task after its work was merged or finished' : 'reopened this task after it was Resolved'}. Carry on from where you left off.${lines.length ? '\n' + lines.join('\n') : ''}\nKeep your Fixed and left list current with update_checklist and call finish again when it is all done. It stays open (Ready) until the owner says it is done; only then call finish with resolve: true.]\n\n`;
  }

  /** The next free branch after a merged one: the task's first branch plus -2, -3… (type/slug stays valid). */
  private async nextBranch(t: Task, w: Worktree): Promise<string> {
    const root = t.branch || w.branch || 'fix/task';
    const taken = new Set(this.data.tasks.flatMap((x) => [x.branch, ...x.worktrees.map((y) => y.branch || '')]).filter(Boolean));
    for (const line of (await git(w.folderPath, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']).catch(() => '')).split('\n')) if (line) taken.add(line);
    for (let i = 2; ; i++) if (!taken.has(`${root}-${i}`)) return `${root}-${i}`;
  }

  // ---------- forms ----------

  /** ask_form for a lead, a bot or a task. The form is a chat message; your answers start the agent's next turn. */
  private formTool(where: { projectId: string; taskId?: string }): ToolSpec {
    return {
      name: 'ask_form',
      description:
        "Ask the owner 3 or more structured questions at once as a form in the chat, instead of listing them in a message. Requires at least 3 questions—never use it for 1–2 quick follow-ups or open-ended replies (just ask in plain chat, or use a [!CHOOSE] block for 2–4 fixed options). Group questions into short sections; the owner pages through one section at a time and can skip any question. Pre-fill a guess only when you have real grounds and say where it came from. After calling it, end your turn with one short line: the owner's answers arrive as their next message, each under its question id.",
      shape: formShape,
      run: async (a) => {
        const spec = normalizeSpec(a);
        const n = questionsOf(spec).length;
        // A newer form replaces one you haven't sent in the same chat.
        for (const m of this.data.messages) {
          if (m.role === 'form' && (m.form?.status === 'open' || m.form?.status === 'dismissed') && m.projectId === where.projectId && (m.taskId || '') === (where.taskId || '')) m.form.status = 'withdrawn';
        }
        const msg = this.addMessage({ ...where, role: 'form', text: spec.title, form: { spec, status: 'open' } });
        const p = this.store.project(where.projectId);
        if (where.taskId) {
          const t = this.store.task(where.taskId);
          this.setQuestion(t, { kind: 'form', text: `Asked you ${n} ${n === 1 ? 'question' : 'questions'}.`, options: [], formId: msg.id });
          this.touch(p, t.title + ': asked you ' + n + ' questions', t);
        } else this.touch(p, 'Asked you ' + n + ' questions');
        this.store.changed();
        return `The form "${spec.title}" with ${n} questions is on the owner's screen. End your turn now with one short line. Their answers arrive as their next message.`;
      },
    };
  }

  private formMessage(id: string): Message & { form: NonNullable<Message['form']> } {
    const m = this.data.messages.find((x) => x.id === id);
    if (!m || m.role !== 'form' || !m.form) throw new HttpError(404, 'No such form');
    return m as Message & { form: NonNullable<Message['form']> };
  }

  /** Your half-filled form, kept as you type so the phone and the Mac show the same. */
  saveFormDraft(id: string, draft: unknown, step?: unknown): { ok: true } {
    const m = this.formMessage(id);
    if (m.form.status === 'withdrawn') throw new HttpError(409, 'The agent replaced this form with a newer one');
    try {
      m.form.draft = cleanDraft(m.form, draft);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    if (typeof step === 'number' && step >= 0 && step < m.form.spec.sections.length) m.form.step = Math.floor(step);
    this.store.changed();
    return { ok: true };
  }

  /** Send: answers go back to the agent and its next turn starts. Sending again sends only what changed. */
  answerForm(id: string, draft: unknown): Message {
    const m = this.formMessage(id);
    if (m.form.status === 'withdrawn') throw new HttpError(409, 'The agent replaced this form with a newer one');
    let clean;
    try {
      clean = cleanDraft(m.form, draft ?? m.form.draft);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const answers = answersFrom(m.form.spec, clean);
    const before = m.form.status === 'sent' ? m.form.answers : undefined;
    if (before && JSON.stringify(before) === JSON.stringify(answers)) throw new HttpError(400, 'Nothing changed since you sent it');
    const text = messageFor(m.form.spec, answers, before);
    const p = this.store.project(m.projectId);
    if (m.taskId) {
      const t = this.store.task(m.taskId);
      if (t.status === 'done') throw new HttpError(409, 'This task is done');
      m.form = { ...m.form, draft: clean, answers, status: 'sent', sentAt: Date.now() };
      if (t.question?.kind === 'form') t.question = undefined;
      if (t.status === 'ready') this.askedAfterReady.set(t.id, { status: 'ready', line: t.line });
      t.status = 'working';
      t.line = 'Back to work.';
      t.updatedAt = Date.now();
      this.store.changed();
      this.queueTurn(t, () => this.taskTurn(t, text));
    } else {
      m.form = { ...m.form, draft: clean, answers, status: 'sent', sentAt: Date.now() };
      this.touch(p, 'You answered ' + m.form.spec.title);
      this.store.changed();
      this.queue('lead:' + p.id, () => this.leadTurn(p, text));
    }
    return m;
  }

  /** Changes a task's model or effort, or moves it to another agent (its next turn starts with a recap). */
  setTaskModel(taskId: string, model?: string, effort?: string, agent?: string, handover?: string): Task {
    const t = this.store.task(taskId);
    if (agent !== undefined && !isAgent(agent)) throw new HttpError(400, 'Unknown agent');
    if (handover !== undefined && handover !== 'full' && handover !== 'summary') throw new HttpError(400, 'handover is summary or full');
    const from = this.stampOf(t.agent || 'claude', t.model, t.effort);
    const to = (agent as AgentId | undefined) || t.agent || 'claude';
    const moved = to !== (t.agent || 'claude');
    const wanted = model !== undefined ? (to === 'claude' && !this.claudeModel(model) ? t.model : model) : moved ? undefined : t.model;
    const c = this.chooseModel(to, wanted, effort ?? t.effort);
    t.agent = to;
    t.model = c.model;
    t.effort = c.effort;
    if (handover === 'full') t.handover = 'full';
    else if (handover === 'summary') delete t.handover;
    if (from.agent !== to || from.model !== t.model) this.noteSwitch(t, from);
    this.store.changed();
    return t;
  }

  /**
   * switch_model: the owner asked a task in chat to move to another model ("@Crew A switch to Gemini 4 Neon").
   * Matches the name against every connected AI's models; the move applies from its next turn.
   */
  private async switchModelTool(t: Task, name: string, effort?: string, full?: boolean): Promise<string> {
    if (!String(name || '').trim()) return 'Say which model.';
    const found = await this.namedModel(name);
    if (typeof found === 'string') return found + ' Ask the owner which one they meant.';
    const { agent, hit } = found;
    this.setTaskModel(t.id, hit?.id ?? '', effort, agent, full ? 'full' : 'summary');
    const label = hit?.label || defaultModel(this.modelsFor(agent))?.label || AGENTS[agent].label;
    const moved = agent !== (t.sessionAgent || t.agent || 'claude');
    return `Done: your next turn runs on ${label}${moved ? ', in a new session that starts from a handover of this task' : ''}. Tell the owner in one line and end your turn; don't start other work now.`;
  }

  /** A connected model by name ("Gemini 4 Neon", "sonnet", "ChatGPT"), or why there is none. */
  private async namedModel(name: string): Promise<{ agent: AgentId; hit?: AgentModel } | string> {
    const want = String(name || '').trim().toLowerCase().replace(/[-_]+/g, ' ');
    const ready = (await this.modelSources()).map((s) => s.agent);
    const norm = (x: string) => x.toLowerCase().replace(/[-_]+/g, ' ');
    const all = ready.flatMap((a) => this.modelsFor(a).map((m) => ({ a, m })));
    const hit =
      all.find(({ m }) => norm(m.label) === want || norm(m.id) === want) ||
      all.find(({ m }) => norm(m.label).startsWith(want) || norm(m.id).startsWith(want)) ||
      all.find(({ m }) => norm(m.label).includes(want));
    const byAgent = ready.find((a) => norm(AGENTS[a].label) === want || a === want);
    if (!hit && !byAgent) {
      const names = ready.map((a) => `${AGENTS[a].label}: ${this.modelsFor(a).map((m) => m.label).join(', ') || 'its default'}`).join('; ');
      return `No connected model called "${name}". Connected: ${names}.`;
    }
    return hit ? { agent: hit.a, hit: hit.m } : { agent: byAgent! };
  }

  /** The coordinator's model for a step, as a pick; a name that matches nothing is left out (the bot's default). */
  private async coordPick(name?: string, effort?: string): Promise<ModelPick | undefined> {
    if (!name || !String(name).trim()) return undefined;
    const found = await this.namedModel(name);
    if (typeof found === 'string') return undefined;
    const e = ALL_EFFORTS.find((x) => x.id === effort || x.label.toLowerCase() === String(effort || '').toLowerCase())?.id;
    return { agent: found.agent, model: found.hit?.id ?? '', ...(e ? { effort: e } : {}) };
  }

  // ---------- review ----------

  async review(taskId: string): Promise<ReviewView> {
    const t = this.store.task(taskId);
    const p = this.store.project(t.projectId);
    await this.linkPrs(t);
    const repos = [];
    for (const w of t.worktrees) {
      await saveWork(w, t.title, () => this.whoOf(t.projectId));
      const live = !w.merged && !w.removed && !w.inPlace;
      const branch = w.inPlace ? undefined : await this.branchOf(t, w);
      // With an open pull request, compare with its base (fetched), like the host does.
      const pr = this.trackedPr(t, w.folderName, branch);
      const prBase = live && pr?.base ? await prForkPoint(w.path, pr.base) : null;
      const files = w.merged ? [] : prBase ? await changedSince(w.path, prBase) : await changedFiles(w).catch(() => []);
      const behind = live ? await behindBase(w.path, w.baseBranch) : { commits: 0, files: [] };
      const mine = new Set(files.map((f) => f.path));
      const yours = live ? await folderState(w.folderPath).catch(() => undefined) : undefined;
      repos.push({
        folderName: w.folderName,
        baseBranch: prBase ? pr!.base! : w.baseBranch,
        basePr: prBase ? pr!.number : undefined,
        host: p.folders.find((f) => f.path === w.folderPath)?.host || 'none',
        files,
        merged: w.merged,
        ...(w.inPlace ? { inPlace: true } : { branch }),
        ...(w.removed ? { removed: true } : {}),
        ...(behind.commits ? { behind: behind.commits, behindOverlap: behind.files.filter((f) => mine.has(f)) } : {}),
        ...(yours ? { yourBranch: yours.branch, yourChanges: yours.changes } : {}),
      });
    }
    return { taskId, summary: t.summary || t.line, repos };
  }

  // ---------- PR workspace ----------
  // Reads only: never commits, fetches or asks the host on the way, so changes show at once (they used to wait on
  // linkPrs, saveWork and two fetches). The base is fetched in the background now and then for the next look.

  /** Where a copy's changes are read: the folder, what they're compared with, and a branch for a copy that's gone or moved on. */
  private async changeSpot(t: Task, w: Worktree, prBase?: string, branch?: string): Promise<{ cwd: string; base: string; head?: string; baseBranch: string }> {
    if (w.inPlace) return { cwd: w.path, base: w.baseCommit, baseBranch: w.baseBranch };
    const baseBranch = prBase || w.baseBranch;
    if (w.removed) {
      const head = branch || w.branch || t.branch;
      return { cwd: w.folderPath, head, baseBranch, base: await forkPoint(w.folderPath, baseBranch, w.baseCommit, head) };
    }
    const head = branch && branch !== (await this.branchOf(t, w)) ? branch : undefined;
    this.fetchBaseSoon(t, w, baseBranch);
    return { cwd: w.path, head, baseBranch, base: await forkPoint(w.path, baseBranch, w.baseCommit, head) };
  }

  private fetchedBase = new Map<string, number>();
  /** Brings origin's base up to date at most every 10 minutes per copy, without waiting, so the next look compares with it. */
  private fetchBaseSoon(t: Task, w: Worktree, base: string) {
    const host = this.data.projects.find((p) => p.id === t.projectId)?.folders.find((f) => f.path === w.folderPath)?.host;
    if (!host || host === 'none' || !base || base === 'HEAD' || this.engine.kind === 'fake') return;
    const key = w.path + '\0' + base;
    if (Date.now() - (this.fetchedBase.get(key) ?? 0) < 10 * 60_000) return;
    this.fetchedBase.set(key, Date.now());
    void git(w.path, ['fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], 15000).catch(() => undefined);
  }

  private async repoChanges(t: Task, w: Worktree): Promise<RepoChanges> {
    const branch = w.inPlace ? undefined : await this.branchOf(t, w);
    const pr = this.trackedPr(t, w.folderName, branch);
    const head: RepoChanges = { taskId: t.id, folderName: w.folderName, ...(branch ? { branch } : {}), baseBranch: pr?.base || w.baseBranch, files: [], ...(w.inPlace ? { inPlace: true } : {}), ...(w.removed ? { removed: true } : {}) };
    if (w.merged) return { ...head, merged: true };
    const at = await this.changeSpot(t, w, pr?.state === 'open' ? pr.base : undefined);
    const { files, uncommitted } = await copyChanges(at.cwd, at.base, at.head);
    const behind = !w.removed && !w.inPlace ? await behindBase(w.path, at.baseBranch).catch(() => ({ commits: 0, files: [] })) : { commits: 0, files: [] };
    const mine = new Set(files.map((f) => f.path));
    return {
      ...head,
      baseBranch: at.baseBranch,
      files,
      ...(uncommitted ? { uncommitted } : {}),
      ...(behind.commits ? { behind: behind.commits, behindOverlap: behind.files.filter((f) => mine.has(f)) } : {}),
    };
  }

  /** GET /api/tasks/:id/changes: the task's changes in each repo, from its copies. */
  async taskChanges(taskId: string): Promise<TaskChanges> {
    const t = this.store.task(taskId);
    const repos = await Promise.all(t.worktrees.map((w) => this.repoChanges(t, w).catch((): RepoChanges => ({ taskId, folderName: w.folderName, baseBranch: w.baseBranch, files: [] }))));
    return { taskId, repos };
  }

  /** GET /api/tasks/:id/changes/file: one file's diff in one of the task's copies. */
  async taskFileDiff(taskId: string, folder: string, file: string): Promise<DiffText> {
    const t = this.store.task(taskId);
    const w = t.worktrees.find((x) => x.folderName === folder);
    if (!w || w.merged) throw new HttpError(404, 'No copy of ' + folder);
    const branch = w.inPlace ? undefined : await this.branchOf(t, w);
    const pr = this.trackedPr(t, w.folderName, branch);
    const at = await this.changeSpot(t, w, pr?.state === 'open' ? pr.base : undefined);
    return fileDiff(at.cwd, at.base, file, at.head);
  }

  /** The copy a pull request's branch can be read from on this Mac: its task's, on that branch or with it locally. */
  private async prSpot(pr: PullRequest): Promise<{ t: Task; w: Worktree; cwd: string; base: string; head?: string; baseBranch: string } | undefined> {
    if (pr.state === 'merged' || pr.state === 'closed') return undefined;
    for (const id of [pr.taskId, ...(pr.alsoTasks || [])]) {
      const t = this.data.tasks.find((x) => x.id === id);
      const w = t?.worktrees.find((x) => x.folderName === pr.folderName && !x.merged && !x.inPlace);
      if (!t || !w) continue;
      const on = w.removed ? w.branch || t.branch : await this.branchOf(t, w);
      const cwd = w.removed ? w.folderPath : w.path;
      if (pr.branch && on !== pr.branch && !(await branchExists(cwd, pr.branch))) continue;
      return { t, w, ...(await this.changeSpot(t, w, pr.base, pr.branch)) };
    }
    return undefined;
  }

  /**
   * GET /api/prs/:id/changes: a pull request's files. From its copy while there is one (source 'copy', uncommitted
   * work included, diffs from /api/prs/:id/file), else from the host with each file's patch (source 'host').
   */
  async prChanges(prId: string): Promise<RepoChanges & { source: 'copy' | 'host'; files: HostFile[] }> {
    const pr = this.prById(prId);
    const spot = await this.prSpot(pr);
    if (spot) {
      const { files, uncommitted } = await copyChanges(spot.cwd, spot.base, spot.head);
      return { source: 'copy', taskId: spot.t.id, folderName: pr.folderName, branch: pr.branch, baseBranch: spot.baseBranch, files, ...(uncommitted ? { uncommitted } : {}) };
    }
    const { folder, api } = await this.prHost(pr);
    const files = api?.files && pr.number ? await api.files(folder, pr.number) : [];
    return { source: 'host', taskId: pr.taskId, folderName: pr.folderName, branch: pr.branch, baseBranch: pr.base || '', files, ...(pr.state === 'merged' ? { merged: true } : {}) };
  }

  /** GET /api/prs/:id/file: one file's diff from the pull request's copy. */
  async prFileDiff(prId: string, file: string): Promise<DiffText> {
    const spot = await this.prSpot(this.prById(prId));
    if (!spot) throw new HttpError(404, `This pull request has no copy on this ${MAC}.`);
    return fileDiff(spot.cwd, spot.base, file, spot.head);
  }

  private prById(id: string): PullRequest {
    const pr = this.data.prs.find((r) => r.id === id);
    if (!pr) throw new HttpError(404, 'No such pull request');
    return pr;
  }

  private async prHost(pr: PullRequest): Promise<{ folder: Folder; api?: HostApi }> {
    const folder = this.data.projects.find((p) => p.id === pr.projectId)?.folders.find((f) => f.name === pr.folderName);
    if (!folder) throw new HttpError(404, 'Its repo is no longer in this project.');
    return { folder, api: await this.host(folder, this.hints[folder.host]).catch(() => undefined) };
  }

  private prDetailCache = new Map<string, PrDetails>();
  /** GET /api/prs/:id/details: checks, reviews and comments from the host, kept 15 seconds (fresh=1 asks again). */
  async prDetails(prId: string, fresh = false): Promise<PrDetails> {
    const pr = this.prById(prId);
    const had = this.prDetailCache.get(prId);
    if (had && !fresh && Date.now() - had.at < 15_000) return had;
    const empty = { prId, checks: [], reviews: [], comments: [], at: Date.now() };
    if (!pr.number) return { ...empty, error: 'Not opened yet, so there is nothing on the host to show.' };
    const { folder, api } = await this.prHost(pr);
    if (!api?.details) return { ...empty, error: folder.host === 'github' ? "The GitHub CLI (gh) isn't signed in, so checks and reviews can't be read. Sign in under Settings, Accounts." : 'This host has no checks or reviews to show here.' };
    try {
      const d: PrDetails = { ...(await api.details(folder, pr.number)), prId, at: Date.now() };
      this.prDetailCache.set(prId, d);
      return d;
    } catch (e) {
      if (had) return had;
      return { ...empty, error: e instanceof RateLimited ? 'GitHub asked us to slow down. Try again in a minute.' : (e as Error).message };
    }
  }

  /** GET /api/prs/:id/checks: lighter CI-only poll (2 GitHub calls vs 7) for active workspace watching. */
  async prChecks(prId: string): Promise<{ checks: import('../shared/types.js').PrCheck[]; summary: PullRequest['checks']; at: number }> {
    const pr = this.prById(prId);
    const now = Date.now();
    if (!pr.number) return { checks: [], summary: 'none', at: now };
    const { folder, api } = await this.prHost(pr);
    if (!api?.checksOnly) {
      const d = await this.prDetails(prId, true);
      return { checks: d.checks, summary: rollupChecks(d.checks), at: d.at };
    }
    const r = await api.checksOnly(folder, pr.number, pr.headSha);
    const summary = rollupChecks(r.checks);
    const had = this.prDetailCache.get(prId);
    if (had) this.prDetailCache.set(prId, { ...had, checks: r.checks, at: now });
    if (pr.state === 'open' && pr.checks !== summary) {
      pr.checks = summary;
      if (r.headSha) pr.headSha = r.headSha;
      pr.updatedAt = now;
      this.store.changed();
      void this.evaluateAutoMerge(pr).catch(() => undefined);
    }
    return { checks: r.checks, summary, at: now };
  }

  private autoMerging = new Set<string>();

  /**
   * POST /api/prs/:id/auto-merge: Hybrid auto-merge. Tries GitHub native auto-merge first (merges even when the Mac
   * sleeps); falls back cleanly to a Surfers app-side watcher pinned to headSha (works on Bitbucket and GitHub repos
   * without branch-protection auto-merge).
   */
  async enableAutoMerge(prId: string, method: MergeMethod = 'squash'): Promise<{ pr: PullRequest; mode: 'host' | 'app' | 'merged'; note: string }> {
    const pr = this.prById(prId);
    if (pr.state !== 'open' || !pr.number) throw new HttpError(400, 'Only open pull requests can use auto-merge.');
    if (pr.draft) throw new HttpError(400, 'This pull request is still a draft. Mark it ready before enabling auto-merge.');
    if (pr.mergeable === 'conflicts') throw new HttpError(400, 'This pull request has conflicts. Resolve them first.');
    const { folder, api } = await this.prHost(pr);
    if (!api) throw new HttpError(400, folder.host === 'github' ? "The GitHub CLI (gh) isn't signed in. Sign in under Settings, Accounts." : `Not signed in to ${folder.host}.`);

    // Try GitHub's native auto-merge first so it still merges if the Mac goes to sleep.
    if (api.enableAutoMerge) {
      const native = await api.enableAutoMerge(folder, pr.number, method).catch((e) => ({ enabled: false, reason: (e as Error).message }));
      if (native.enabled) {
        pr.autoMerge = { mode: 'host', method, headSha: pr.headSha, armedAt: Date.now() };
        pr.updatedAt = Date.now();
        const note = `Auto-merge enabled on GitHub (${method}) for #${pr.number} — will merge when checks pass, even if your ${MAC} sleeps.`;
        this.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: note });
        this.store.changed();
        this.schedulePrs();
        return { pr, mode: 'host', note };
      }
    }

    // Fallback: Surfers app-side watcher (works on Bitbucket and GitHub repos without branch rules).
    pr.autoMerge = { mode: 'app', method, headSha: pr.headSha, armedAt: Date.now() };
    pr.updatedAt = Date.now();
    // If checks already passed and PR is clean right now, merge immediately.
    if (prStage(pr) === 'ready' && pr.checks === 'pass') {
      const merged = await this.tryAppAutoMerge(pr);
      if (merged) {
        return { pr, mode: 'merged', note: `All checks already passed — merged pull request #${pr.number} (${method}).` };
      }
    }
    const note = `Auto-merge armed in Surfers (${method}) for #${pr.number} — will merge as soon as checks pass while your ${MAC} is awake.`;
    this.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: note });
    this.store.changed();
    this.schedulePrs();
    return { pr, mode: 'app', note };
  }

  /** DELETE /api/prs/:id/auto-merge: cancels GitHub native or Surfers watcher auto-merge. */
  async disableAutoMerge(prId: string): Promise<{ ok: true }> {
    const pr = this.prById(prId);
    const prev = pr.autoMerge;
    if (prev?.mode === 'host' && pr.number) {
      const { folder, api } = await this.prHost(pr).catch(() => ({ folder: undefined, api: undefined }));
      if (folder && api?.disableAutoMerge) await api.disableAutoMerge(folder, pr.number).catch(() => undefined);
    }
    delete pr.autoMerge;
    pr.updatedAt = Date.now();
    if (prev && pr.number) {
      this.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: `Auto-merge cancelled for pull request #${pr.number}.` });
    }
    this.store.changed();
    this.schedulePrs();
    return { ok: true };
  }

  /** Evaluates app-side auto-merge safety guardrails and merges when ready. */
  private async evaluateAutoMerge(pr: PullRequest): Promise<void> {
    if (pr.state !== 'open') {
      if (pr.autoMerge) {
        delete pr.autoMerge;
        this.store.changed();
      }
      return;
    }
    const am = pr.autoMerge;
    if (!am || am.mode !== 'app' || am.paused) return;
    // Safety guardrail #1: new commits pushed after arming pause auto-merge so unreviewed commits aren't merged.
    if (am.headSha && pr.headSha && am.headSha !== pr.headSha) {
      am.paused = 'New commits were pushed after auto-merge was armed.';
      this.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: `Auto-merge paused on #${pr.number}: ${am.paused}` });
      this.store.changed();
      return;
    }
    // Safety guardrail #2: failed checks or conflicts pause auto-merge and notify.
    if (pr.checks === 'fail' || pr.mergeable === 'conflicts') {
      am.paused = pr.checks === 'fail' ? 'A check failed.' : 'Pull request has conflicts.';
      this.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: `Auto-merge paused on #${pr.number}: ${am.paused}` });
      this.store.changed();
      return;
    }
    // Merge once ready: immediately if checks passed, or after a 30s grace window if the repo has no CI checks.
    const readyNow = prStage(pr) === 'ready' && (pr.checks === 'pass' || (pr.checks === 'none' && Date.now() - am.armedAt >= 30_000));
    if (readyNow) await this.tryAppAutoMerge(pr);
  }

  private async tryAppAutoMerge(pr: PullRequest): Promise<boolean> {
    const am = pr.autoMerge;
    if (!am || pr.state !== 'open' || !pr.number || this.autoMerging.has(pr.id)) return false;
    this.autoMerging.add(pr.id);
    try {
      const { folder, api } = await this.prHost(pr);
      if (!api) return false;
      await api.mergePr(folder, pr.number, am.method);
      pr.state = 'merged';
      delete pr.mergeable;
      delete pr.autoMerge;
      pr.updatedAt = Date.now();
      const msg = `Auto-merged pull request #${pr.number} (${am.method}) after checks passed.`;
      this.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: msg });
      const p = this.data.projects.find((x) => x.id === pr.projectId);
      if (p) p.pending.push(`"${pr.title}" ${msg}`);
      for (const t of this.data.tasks.filter((x) => prOfTask(pr, x.id))) {
        if (t.id !== pr.taskId) this.addMessage({ projectId: pr.projectId, taskId: t.id, role: 'system', text: msg });
        if (t.status === 'done') continue;
        const how = await this.doneBy(t);
        if (how) this.settleBy(t, how);
        else await this.pruneSteps(t);
      }
      this.store.changed();
      return true;
    } catch (e) {
      if (pr.autoMerge) {
        pr.autoMerge.paused = 'Could not auto-merge: ' + (e as Error).message;
        this.addMessage({ projectId: pr.projectId, taskId: pr.taskId, role: 'system', text: `Auto-merge paused on #${pr.number}: ${pr.autoMerge.paused}` });
        this.store.changed();
      }
      return false;
    } finally {
      this.autoMerging.delete(pr.id);
    }
  }

  /** GET /api/prs/:id/checks/:job/log: the end of a CI job's log, around its first error. */
  async prCheckLog(prId: string, job: number): Promise<{ text: string }> {
    const { folder, api } = await this.prHost(this.prById(prId));
    if (!api?.jobLog) throw new HttpError(400, "This host's logs can't be read here. Open the check on the host.");
    return { text: await api.jobLog(folder, job) };
  }

  /** POST /api/prs/:id/checks/:job/rerun: runs a CI job again; the PR's status follows on its next check. */
  async prRerun(prId: string, job: number): Promise<{ ok: true }> {
    const pr = this.prById(prId);
    const { folder, api } = await this.prHost(pr);
    if (!api?.rerunJob) throw new HttpError(400, "This host's checks can't be re-run from here.");
    await api.rerunJob(folder, job);
    this.prDetailCache.delete(prId);
    setTimeout(() => this.checkPrsSoon(), 5000).unref?.();
    return { ok: true };
  }

  /*
   * Autofix: when a check fails on a pull request a task opened, that task's agent gets a turn with the failing
   * checks and their logs, fixes the cause in its copy and pushes (open_pr). On unless Settings or the PR's ⋯ menu
   * turns it off. One try per failing commit, at most AUTOFIX_TRIES in a row; the count starts over when checks pass
   * or you press Fix checks. It waits for every check to finish, and for a task that is working or waiting on you.
   */
  private autofixLooking = new Set<string>();

  /** Autofix is on for this pull request: Settings (on unless turned off) and its own ⋯ menu. */
  private autofixOn(pr: PullRequest): boolean {
    return this.data.settings?.prAutofix !== false && !pr.autofixOff;
  }

  /** The task (and its copy) that can fix a pull request: the one that opened it, else one that pushed to it. */
  private autofixTask(pr: PullRequest): Task | undefined {
    for (const id of [pr.taskId, ...(pr.alsoTasks || [])]) {
      const t = this.data.tasks.find((x) => x.id === id);
      if (t && t.status !== 'done' && t.worktrees.some((w) => w.folderName === pr.folderName && !w.merged && !w.removed && !w.inPlace)) return t;
    }
    return undefined;
  }

  /** After each look at a pull request: starts, follows or ends autofix on it. force: Fix checks, from you. */
  private async considerAutofix(pr: PullRequest, force = false): Promise<boolean> {
    if (pr.state !== 'open') return false;
    const af = pr.autofix;
    const label = pr.folderName + (pr.number ? ' #' + pr.number : '');
    if (pr.checks === 'pass') {
      if (!af) return false;
      const t = this.autofixTask(pr);
      if (t && af.state !== 'stopped') {
        const line = `${label}: checks pass after ${af.tries === 1 ? 'one autofix try' : af.tries + ' autofix tries'}.`;
        this.addMessage({ projectId: pr.projectId, taskId: t.id, role: 'system', text: line });
        // CI is green again: that is when you hear about it (the fix itself didn't ping).
        if (t.status === 'ready' && !this.running(t)) {
          t.line = line;
          t.readyAt = Date.now();
        }
      }
      delete pr.autofix;
      this.store.changed();
      return false;
    }
    if (pr.checks !== 'fail' || !pr.number || !pr.headSha || (pr.draft && !force)) return false;
    if (!force) {
      if (!this.autofixOn(pr)) return false;
      if (af?.state === 'stopped' || af?.state === 'fixing' || af?.sha === pr.headSha) return false;
    }
    if (this.autofixLooking.has(pr.id)) return false;
    const t = this.autofixTask(pr);
    if (!t) return false;
    // Busy, or waiting on your answer: it is tried again on the next look.
    if (!force && (this.running(t) || t.status === 'needs' || t.question)) return false;
    const tries = force ? 0 : af?.tries || 0;
    if (tries >= AUTOFIX_TRIES) {
      this.stopAutofix(pr, t, `Checks still fail after ${AUTOFIX_TRIES} tries.`);
      return false;
    }
    this.autofixLooking.add(pr.id);
    try {
      const { folder, api } = await this.prHost(pr);
      if (!api) return false;
      const checks = api.checksOnly ? (await api.checksOnly(folder, pr.number, pr.headSha)).checks : api.details ? (await api.details(folder, pr.number)).checks : [];
      // Every check has its say first, so one turn sees every failure.
      if (!force && checks.some((c) => c.state === 'running' || c.state === 'queued')) return false;
      const failing = checks.filter((c) => c.state === 'fail');
      if (!failing.length && !force) return false;
      const logs = await Promise.all(failing.slice(0, 3).map((c) => (c.job && api.jobLog ? api.jobLog(folder, c.job).catch(() => '') : Promise.resolve(''))));
      const sha = pr.headSha;
      const names = failing.map((c) => c.name);
      pr.autofix = { state: 'fixing', tries: tries + 1, sha, failed: names, at: Date.now() };
      pr.updatedAt = Date.now();
      const said = `Autofix try ${tries + 1} of ${AUTOFIX_TRIES}: ${names.length ? names.join(', ') + ' failed' : 'checks failed'} on ${label}. Fixing it.`;
      this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: said });
      t.status = 'working';
      t.line = 'Fixing CI on ' + label + '.';
      t.updatedAt = Date.now();
      this.store.changed();
      const prompt = autofixPrompt(pr, failing, logs, tries + 1);
      this.queueTurn(t, async () => {
        await this.taskTurn(t, prompt);
        const cur = this.data.prs.find((r) => r.id === pr.id);
        if (cur?.autofix?.state === 'fixing' && cur.autofix.sha === sha) {
          const why = replyText(t.summary || t.line || '').trim();
          this.stopAutofix(cur, t, why ? 'No fix pushed: ' + why : 'No fix was pushed.');
        } else if (cur?.autofix?.state === 'pushed' && t.readyAt && t.seenAt !== undefined) {
          // The fix is out, CI runs again: no Ready ping yet. You hear when checks pass, or when autofix stops.
          t.seenAt = Math.max(t.seenAt, t.readyAt);
        }
      });
      return true;
    } catch (e) {
      console.error('[autofix]', pr.id, e);
      return false;
    } finally {
      this.autofixLooking.delete(pr.id);
    }
  }

  /** Autofix gave up: the pull request says why, and the task needs you. */
  private stopAutofix(pr: PullRequest, t: Task | undefined, why: string) {
    pr.autofix = { ...(pr.autofix || { tries: AUTOFIX_TRIES }), state: 'stopped', why, at: Date.now() };
    pr.updatedAt = Date.now();
    const label = pr.folderName + (pr.number ? ' #' + pr.number : '');
    if (t) {
      this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: `Autofix stopped on ${label}. ${why}` });
      if (!this.running(t) && t.status !== 'done') this.waitOnOwner(t, `Autofix stopped on ${label}: ${why}`);
    }
    this.store.changed();
  }

  /** A push reached a pull request autofix was working on: CI runs again on the fix. */
  private autofixPushed(pr: PullRequest) {
    if (pr.autofix?.state !== 'fixing') return;
    pr.autofix = { ...pr.autofix, state: 'pushed', at: Date.now() };
    pr.updatedAt = Date.now();
  }

  /** POST /api/prs/:id/autofix { off }: turns autofix off or on for one pull request. */
  setPrAutofix(prId: string, off: boolean): { note: string } {
    const pr = this.prById(prId);
    const label = pr.folderName + (pr.number ? ' #' + pr.number : '');
    if (off) pr.autofixOff = true;
    else {
      delete pr.autofixOff;
      if (pr.autofix?.state === 'stopped') delete pr.autofix;
    }
    pr.updatedAt = Date.now();
    this.store.changed();
    if (!off) void this.considerAutofix(pr).catch(() => undefined);
    const global = this.data.settings?.prAutofix === false;
    return { note: off ? `Autofix is off for ${label}` : global ? `Autofix is on for ${label}, though it is off in Settings` : `Autofix is on for ${label}` };
  }

  /**
   * POST /api/prs/:id/fix, the Fix checks button: a try right now with the failing logs, the count started over.
   * started false: no copy of its branch is left on this Mac, so the caller asks the crew in words instead.
   */
  async fixPrNow(prId: string): Promise<{ started: boolean }> {
    const pr = this.prById(prId);
    if (pr.autofix?.state === 'fixing') return { started: true };
    return { started: await this.considerAutofix(pr, true) };
  }

  /**
   * POST /api/prs/:id/untrack: Surfers stops following a pull request. It stays on the host as it is; linkPrs won't
   * pick it up again (prIgnore), until a task opens a pull request from that branch again.
   */
  untrackPr(prId: string): { ok: true } {
    const pr = this.prById(prId);
    const keys = prIgnoreKeys(pr);
    this.data.prIgnore = [...new Set([...(this.data.prIgnore || []), ...keys])].slice(-500);
    this.data.prs = this.data.prs.filter((r) => r !== pr);
    this.prDetailCache.delete(prId);
    this.prChecked.delete(prId);
    for (const id of [pr.taskId, ...(pr.alsoTasks || [])]) {
      if (this.data.tasks.some((t) => t.id === id)) this.addMessage({ projectId: pr.projectId, taskId: id, role: 'system', text: `Stopped following ${pr.number ? 'pull request #' + pr.number : 'the pushed branch ' + (pr.branch || '')}. It stays on ${pr.host === 'bitbucket' ? 'Bitbucket' : 'GitHub'} as it is.` });
    }
    this.store.changed();
    return { ok: true };
  }

  private ignoredPr(projectId: string, folderName: string, x: { number?: number; branch?: string }): boolean {
    const keys = new Set(this.data.prIgnore || []);
    return (x.number !== undefined && keys.has(`${projectId}:${folderName}#${x.number}`)) || (!!x.branch && keys.has(`${projectId}:${folderName}@${x.branch}`));
  }

  /** The pull request a task tracks for a repo, from the given branch when there is one (older ones have no branch), open first. */
  private trackedPr(t: Task, folderName: string, branch?: string): PullRequest | undefined {
    const mine = this.prsOf(t).filter((r) => r.folderName === folderName && r.state !== 'closed' && (!branch || !r.branch || r.branch === branch));
    return mine.find((r) => r.state === 'open' || r.state === 'untracked') || mine[0];
  }

  /**
   * Picks up pull requests opened outside the Open pull request button, usually by the agent
   * itself with gh or git push, so Review and the task card know about them. A copy on a branch whose pull request
   * another task opened (it checked that branch out and pushed to it) tracks that pull request too.
   */
  async linkPrs(t: Task): Promise<void> {
    const p = this.store.project(t.projectId);
    for (const w of t.worktrees.filter((x) => !x.merged)) {
      const folder = p.folders.find((f) => f.path === w.folderPath);
      if (!folder || folder.host === 'none' || folder.host === 'other') continue;
      if (!w.inPlace) await this.branchOf(t, w);
      // A task can open more than one pull request from the same repo, one per branch it pushed. Track each of them.
      // One pushed but never opened by the app (untracked) is looked for too: the agent may have opened, even merged, it with gh.
      const known = (branch: string) => this.ignoredPr(p.id, w.folderName, { branch }) || this.prsOf(t).some((r) => r.folderName === w.folderName && r.branch === branch && r.state !== 'closed' && r.state !== 'untracked');
      // Your own folder (same-folder tasks) has your whole history, so only its pushed branch counts there.
      const branches = [...new Set(w.inPlace ? [...(await pushedBranches(w.path)), t.branch] : await worktreeBranches(w.path, [t.branch, w.branch || t.branch]))].filter((b) => b && b !== w.baseBranch && !known(b));
      if (!branches.length) continue;
      const api = await this.host(folder).catch(() => undefined);
      if (!api) continue;
      // Branches the copy is on now (and pushes to): only these make another task's pull request this one's too.
      const now = w.inPlace || w.removed ? [] : await pushedBranches(w.path);
      for (const branch of branches) {
        const found = await api.findPr(folder, branch).catch(() => undefined);
        if (!found || this.ignoredPr(p.id, w.folderName, found)) continue;
        const pushed = this.prsOf(t).find((r) => r.folderName === w.folderName && r.branch === branch && r.state === 'untracked');
        if (pushed && !this.data.prs.some((r) => r !== pushed && r.projectId === p.id && r.folderName === w.folderName && r.number === found.number)) {
          Object.assign(pushed, { number: found.number, url: found.url, title: found.title || pushed.title, state: found.state, headSha: found.headSha, base: found.base, draft: found.draft, updatedAt: Date.now() });
          this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: `Found pull request #${found.number} for ${branch}${found.state === 'merged' ? ', already merged' : found.state === 'closed' ? ', closed' : ''}. Tracking it.` });
          this.store.changed();
          continue;
        }
        if (found.state === 'closed') continue;
        const had = this.data.prs.find((r) => r.projectId === p.id && r.folderName === w.folderName && r.number === found.number);
        if (had) {
          if (prOfTask(had, t.id) || !now.includes(branch)) continue;
          had.alsoTasks = [...(had.alsoTasks || []), t.id];
          const owner = this.data.tasks.find((x) => x.id === had.taskId);
          this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: `Found pull request #${found.number} for ${branch}${owner ? `, opened by "${owner.title}"` : ''}. Tracking it here too.` });
          this.store.changed();
          continue;
        }
        this.data.prs.push({
          id: newId('pr'),
          projectId: p.id,
          taskId: t.id,
          folderName: w.folderName,
          host: folder.host,
          number: found.number,
          url: found.url,
          title: found.title,
          state: found.state,
          checks: 'none',
          headSha: found.headSha,
          branch,
          base: found.base,
          draft: found.draft,
          updatedAt: Date.now(),
        });
        this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: `Found ${found.draft && found.state === 'open' ? 'draft ' : ''}pull request #${found.number} for ${branch}${found.state === 'merged' ? ', already merged' : ''}. Tracking it.` });
        this.store.changed();
      }
    }
  }

  async merge(taskId: string): Promise<void> {
    const t = this.store.task(taskId);
    return this.appStep(t, 'Merging into ' + (t.worktrees[0]?.baseBranch || 'main'), () => this.mergeLocal(taskId));
  }

  private async mergeLocal(taskId: string): Promise<void> {
    const t = this.store.task(taskId);
    const p = this.store.project(t.projectId);
    if (t.worktrees.some((w) => w.inPlace)) throw new HttpError(409, 'This task worked straight in your folder, so its changes are already there.');
    let aside = false;
    for (const w of t.worktrees.filter((x) => !x.merged)) if (await this.mergeHere(t, p, w)) aside = true;
    this.settle(t, 'merged', aside ? 'Merged into ' + (t.worktrees[0]?.baseBranch || 'its base') + ', your folder untouched' : 'Merged here');
  }

  /** Merges one repo of a task into your folder and removes its copy. True when it went aside (your folder was busy). */
  private async mergeHere(t: Task, p: Project, w: Worktree): Promise<boolean> {
    let aside = false;
    await saveWork(w, t.title, () => this.whoOf(t.projectId));
    const files = await changedFiles(w);
    const branch = await this.branchOf(t, w);
    if (files.length) {
      try {
        if ((await mergeInto(w.folderPath, branch, w.baseBranch, 'Merge ' + t.title, await this.whoOf(t.projectId))) === 'aside') aside = true;
      } catch (e) {
        this.store.changed();
        throw new HttpError(409, (e as Error).message);
      }
    }
    w.merged = true;
    if (!w.removed) await removeWorktree(w.folderPath, w.path);
    this.unlinkCopy(t, w);
    if (!p.keepMergedBranches) await deleteMergedBranchIn(w.folderPath, branch, w.baseBranch);
    this.store.changed();
    return aside;
  }

  /**
   * Update from main: brings the base branch's newer commits into the task's copy. When they clash,
   * nothing changes and the task is asked to merge them itself and sort out the clashing files.
   */
  async updateFromBase(taskId: string): Promise<{ updated: string[]; clashes: string[] }> {
    const t = this.store.task(taskId);
    return this.appStep(t, 'Bringing in changes from ' + (t.worktrees[0]?.baseBranch || 'main'), () => this.updateFromBaseInner(taskId));
  }

  private async updateFromBaseInner(taskId: string): Promise<{ updated: string[]; clashes: string[] }> {
    const t = this.store.task(taskId);
    if (this.running(t)) throw new HttpError(409, 'This task is still working. Wait for it, or stop it first.');
    const updated: string[] = [];
    const clashes: string[] = [];
    for (const w of t.worktrees.filter((x) => !x.merged && !x.removed && !x.inPlace)) {
      if (!(await behindBase(w.path, w.baseBranch)).commits) continue;
      await saveWork(w, t.title, () => this.whoOf(t.projectId));
      const r = await mergeBaseIn(w.path, w.baseBranch, await this.whoOf(t.projectId));
      if (r.ok) updated.push(w.folderName);
      else clashes.push(...r.files.map((f) => (t.worktrees.length > 1 ? w.folderName + '/' + f : f)));
    }
    if (updated.length) this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: `Brought in the newer changes from ${t.worktrees[0]?.baseBranch || 'the base branch'}.` });
    if (clashes.length) {
      const base = t.worktrees[0]?.baseBranch || 'the base branch';
      this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: `Newer changes on ${base} clash with this task in ${clashes.length === 1 ? clashes[0] : clashes.length + ' files'}. Asked the task to sort it out.` });
      t.status = 'working';
      t.line = 'Sorting out changes from ' + base + '.';
      this.queueTurn(t, () =>
        this.taskTurn(t, `The owner wants this task's branch brought up to date with ${base}. Merging it clashes in: ${clashes.join(', ')}. In your copy, run git merge ${base}, resolve those files so both changes still work, run the tests, commit, then call finish again.`),
      );
    }
    await this.refreshOverlaps(t).catch(() => undefined);
    this.store.changed();
    return { updated, clashes };
  }

  /** What Project settings shows under "Set up each copy": each repo's setup command (or the app's guess) and the files copied in. */
  async copySettings(projectId: string): Promise<CopySettingsView> {
    const p = this.store.project(projectId);
    const repos = p.folders.filter((f) => f.isGit);
    const folders = repos.map((f) => {
      const guess = guessSetup(f.path);
      const custom = p.setup?.[f.path] !== undefined;
      return { path: f.path, name: f.name, guess, custom, command: custom ? p.setup![f.path] : guess };
    });
    if (p.copyFiles) return { folders, copyFiles: p.copyFiles, copyGuess: false };
    const found = new Set<string>();
    for (const f of repos) for (const x of await ignoredEnvFiles(f.path)) found.add(x);
    return { folders, copyFiles: [...found], copyGuess: true };
  }

  /** A task's copy of one repo, for Show in Finder and Open in Terminal. */
  copyFolder(taskId: string, folderName: string): string {
    const t = this.store.task(taskId);
    const w = t.worktrees.find((x) => (!folderName || x.folderName === folderName) && !x.merged && !x.removed);
    if (!w || !fs.existsSync(w.path)) throw new HttpError(404, 'This task has no copy any more');
    return w.path;
  }

  /** Every task copy on this Mac, for Settings, Storage: the open ones, and ones left behind by tasks that ended or were deleted. */
  async copies(withSizes = false): Promise<CopyView[]> {
    const out: (CopyView & { repo: string })[] = [];
    const seen = new Set<string>();
    for (const t of this.data.tasks) {
      const p = this.data.projects.find((x) => x.id === t.projectId);
      for (const w of t.worktrees.filter((x) => !x.merged && !x.removed && !x.inPlace)) {
        if (!fs.existsSync(w.path)) continue;
        seen.add(realOr(path.resolve(w.path)));
        out.push({ repo: w.folderPath, path: w.path, folderName: w.folderName, branch: w.branch || t.branch, projectId: t.projectId, projectName: p?.name, taskId: t.id, taskTitle: t.title, status: t.status, leftover: t.status === 'done' });
      }
    }
    const repos = new Map<string, Project>();
    for (const p of this.data.projects) for (const f of p.folders.filter((x) => x.isGit)) if (!repos.has(f.path)) repos.set(f.path, p);
    const ours = path.resolve(this.store.dir, 'worktrees');
    for (const [repo, project] of repos) {
      for (const w of await listWorktrees(repo)) {
        const abs = path.resolve(w.path);
        if (seen.has(realOr(abs))) continue;
        // Compared with links resolved on both sides: git reports real paths (/private/tmp for /tmp), and an old
        // data-folder path goes through the link its move left.
        const real = realOr(abs);
        const isOurs = [ours, ...copyFolders(path.resolve(repo))].some((d) => real.startsWith(realOr(d) + path.sep) || abs.startsWith(d + path.sep));
        if (!isOurs) continue;
        seen.add(real);
        const t = this.data.tasks.find((x) => x.worktrees.some((y) => realOr(path.resolve(y.path)) === real));
        out.push({ repo, path: w.path, folderName: path.basename(repo), branch: w.branch, projectId: project.id, projectName: project.name, ...(t ? { taskId: t.id, taskTitle: t.title, status: t.status } : {}), leftover: true });
      }
    }
    if (withSizes) await Promise.all(out.map(async (c) => (c.mb = await folderMB(c.path))));
    this.copyRepos = new Map(out.map((c) => [path.resolve(c.path), c.repo]));
    return out.map(({ repo: _r, ...c }) => c);
  }
  private copyRepos = new Map<string, string>();

  /** Removes left-behind copies. Work not yet on a branch is committed to it first, so nothing is lost; branches stay. */
  async removeLeftovers(paths: string[]): Promise<{ removed: number }> {
    const wanted = new Set(paths.map((x) => realOr(path.resolve(x))));
    const leftovers = (await this.copies()).filter((c) => c.leftover && wanted.has(realOr(path.resolve(c.path))));
    for (const c of leftovers) {
      const repo = this.copyRepos.get(path.resolve(c.path));
      if (!repo) continue;
      if (c.branch && fs.existsSync(c.path)) await commitAll(c.path, 'Saved by Surfers before removing this copy', () => this.whoOf(c.projectId, repo)).catch(() => false);
      await removeWorktree(repo, c.path);
      const t = c.taskId ? this.data.tasks.find((x) => x.id === c.taskId) : undefined;
      const w = t?.worktrees.find((x) => path.resolve(x.path) === path.resolve(c.path));
      if (t && w) {
        w.removed = true;
        w.branch = c.branch || w.branch;
        this.unlinkCopy(t, w);
      }
    }
    this.store.changed();
    return { removed: leftovers.length };
  }

  async openPr(taskId: string): Promise<PullRequest[]> {
    return (await this.openPrs(taskId)).made;
  }

  /**
   * Saves a task's work, pushes its branches and opens a pull request per changed repo. Used by the
   * Review button, the task's open_pr and the lead's open_task_pr. A repo that already has one open
   * gets its latest work pushed to it instead, and comes back under already.
   */
  async openPrs(taskId: string, quietLocal = false, text?: PrText): Promise<{ made: PullRequest[]; already: PullRequest[]; pushed: PullRequest[]; errors: string[] }> {
    const t = this.store.task(taskId);
    return this.appStep(t, this.prsOf(t).some((r) => r.state === 'open') ? 'Pushing to the pull request' : 'Opening a pull request', () => this.openPrsInner(taskId, quietLocal, text));
  }

  /**
   * The description of a task's pull request: what its agent wrote (Problem, Solution, Examples), else one made from
   * your request and its summary. Never an AI attribution line (stripAttribution), whichever agent wrote it.
   */
  private async prBodyOf(t: Task, w: Worktree): Promise<string> {
    if (t.prText && !prTextGap(t.prText)) return prBody(t.prText);
    const files = (await changedFiles(w).catch(() => [] as ReviewFile[])).map((f) => f.path);
    return fallbackPrBody({ brief: t.brief, summary: t.summary, files });
  }

  private async openPrsInner(taskId: string, quietLocal = false, text?: PrText): Promise<{ made: PullRequest[]; already: PullRequest[]; pushed: PullRequest[]; errors: string[] }> {
    const t = this.store.task(taskId);
    if (text) t.prText = text;
    const p = this.store.project(t.projectId);
    const made: PullRequest[] = [];
    const already: PullRequest[] = [];
    const pushed: PullRequest[] = [];
    const errors: string[] = [];
    if (t.worktrees.some((w) => w.inPlace)) throw new HttpError(409, 'This task worked straight in your folder, on your own branch. Commit and push from there.');
    for (const w of t.worktrees.filter((x) => !x.merged && !x.removed)) {
      await saveWork(w, t.title, () => this.whoOf(t.projectId));
      if (!(await changedFiles(w)).length) continue;
      const folder = p.folders.find((f) => f.path === w.folderPath);
      if (!folder || folder.host === 'none') {
        if (!quietLocal) errors.push(w.folderName + ' has no remote. Use Merge here for it.');
        continue;
      }
      const branch = await this.branchOf(t, w);
      if (branch === w.baseBranch || branch === 'main' || branch === 'master') {
        errors.push(`${w.folderName} is on ${branch}, the owner's branch, not one of its own, so it was not pushed.`);
        continue;
      }
      // One pull request per branch: a copy that moved to a new branch gets a new one, an older one stays tracked.
      // No "Co-Authored-By: Claude" or "Generated with …" in what goes out, whichever agent made the commits.
      await cleanUnpushedMessages(w.path, branch, cleanCommitMessage).catch((e) => console.error('[clean commits]', w.folderName, e));
      const tracked = this.trackedPr(t, w.folderName, branch);
      if (tracked) {
        already.push(tracked);
        try {
          await git(w.path, ['push', 'origin', branch]);
          pushed.push(tracked);
          this.autofixPushed(tracked);
        } catch (e) {
          errors.push('Could not push ' + w.folderName + ': ' + this.notePushRefusal(p, (e as Error).message, await this.whoOf(p.id)));
        }
        // A new description from the agent goes on the open pull request too.
        if (text && tracked.number && tracked.state === 'open') {
          const api = await this.host(folder).catch(() => undefined);
          if (api?.updatePr) await api.updatePr(folder, tracked.number, await this.prBodyOf(t, w)).catch((e) => errors.push(`Pushed ${w.folderName}, but its description could not be updated: ${(e as Error).message}`));
        }
        continue;
      }
      try {
        await git(w.path, ['push', '-u', 'origin', branch]);
      } catch (e) {
        errors.push('Could not push ' + w.folderName + ': ' + this.notePushRefusal(p, (e as Error).message, await this.whoOf(p.id)));
        continue;
      }
      // Opening one again from an untracked branch follows it again.
      if (this.data.prIgnore) this.data.prIgnore = this.data.prIgnore.filter((k) => k !== `${p.id}:${w.folderName}@${branch}`);
      const api = await this.host(folder);
      const body = await this.prBodyOf(t, w);
      const title = stripAttribution(t.title) || t.title;
      const pr: PullRequest = { id: newId('pr'), projectId: p.id, taskId: t.id, folderName: w.folderName, host: folder.host, url: compareUrl(folder, branch, w.baseBranch), title, state: 'untracked', checks: 'none', branch, base: w.baseBranch, updatedAt: Date.now() };
      if (api) {
        try {
          const r = await api.openPr(folder, branch, w.baseBranch, title, body);
          Object.assign(pr, { number: r.number, url: r.url, headSha: r.headSha, state: 'open' });
        } catch (e) {
          errors.push('Pushed ' + w.folderName + ', but the host said: ' + (e as Error).message);
        }
      } else if (folder.host === 'github') {
        errors.push(`Pushed ${w.folderName}, but the app opens GitHub pull requests through the GitHub CLI (gh), which isn't set up: open it at ${pr.url}, or install gh and sign in under Settings, Accounts (or gh auth login).`);
      }
      this.data.prs.push(pr);
      made.push(pr);
    }
    if (made.length) {
      t.line = made.length === 1 ? 'Pull request opened.' : made.length + ' pull requests opened.';
      p.pending.push(`Pull requests opened for "${t.title}": ${made.map((m) => m.url).join(', ')}`);
      this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: t.line });
    }
    this.store.changed();
    if (made.some((x) => x.number) || pushed.length) this.checkPrsSoon();
    if (errors.length && !made.length && !already.length) throw new HttpError(409, errors.join(' '));
    if (errors.length) this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: errors.join(' ') });
    return { made, already, pushed, errors };
  }

  sendBack(taskId: string, note: string): void {
    const t = this.store.task(taskId);
    if (!note.trim()) throw new HttpError(400, 'Say what to change');
    this.addMessage({ projectId: t.projectId, taskId, role: 'user', text: note });
    t.status = 'working';
    t.line = 'Sent back to the task.';
    this.store.changed();
    this.queueTurn(t, () => this.taskTurn(t, 'The owner reviewed your change and sent it back with this note:\n' + note));
  }

  /**
   * Mark as resolved, from the task's ⋯ menu on the Mac and the phone (and Mark done on older phones): closes it
   * without merging and without an agent turn. It stops first if it is working; its branch stays, and writing to it reopens it.
   */
  async resolveTask(taskId: string): Promise<void> {
    const t = this.store.task(taskId);
    if (t.status === 'done') return;
    await this.haltForClose(t);
    this.markDone(t, 'Marked resolved');
  }

  /** close_task: the owner asked the lead or bot to drop a task. It stops if it is working, and its branch stays. */
  async closeTask(taskId: string, reason: string, projectId?: string): Promise<string> {
    const t = this.store.task(taskId);
    if (projectId && t.projectId !== projectId) throw new Error('That task belongs to another project');
    if (t.status === 'done') return 'That task is already done.';
    await this.haltForClose(t);
    const why = reason.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '').slice(0, 120);
    this.markDone(t, why ? 'Closed: ' + why[0].toLowerCase() + why.slice(1) : 'Closed');
    return `Closed "${t.title}". Its branch stays, and messaging it reopens it.`;
  }

  /**
   * Remove anyway: repos taken off a crew member leave the open tasks that use them. A copy's work is saved on its
   * branch before the copy goes, so nothing is lost. A task left with no folders closes. One with others goes on
   * without the repo: a working one stops and carries on at once, and the agent is told at the start of its next turn,
   * so it doesn't reach for a folder that's gone.
   */
  private async dropFolders(tasks: Task[], removed: Folder[]) {
    const paths = new Set(removed.map((r) => r.path));
    for (const t of tasks) {
      const gone = removed.filter((r) => t.folders.includes(r.path));
      const names = gone.map((r) => r.name).join(' and ');
      const was = gone.length === 1 ? 'was' : 'were';
      if (t.folders.every((f) => paths.has(f))) {
        await this.closeTask(t.id, `${names} ${was} removed from the crew member`);
        continue;
      }
      const wasWorking = this.running(t);
      if (wasWorking) {
        // Like an interjection: the turn ends without a Stopped card, and the turn queued below carries on.
        this.halt(t.id, 'interjected');
        await this.chains.get('task:' + t.id);
      }
      const saved: string[] = [];
      for (const w of t.worktrees.filter((x) => paths.has(x.folderPath))) {
        if (!w.inPlace && !w.merged && !w.removed) {
          await saveWork(w, t.title, () => this.whoOf(t.projectId)).catch((e) => console.error('[remove anyway]', t.id, e));
          w.branch = (await headBranch(w.path)) || w.branch || t.branch;
          await removeWorktree(w.folderPath, w.path);
          saved.push(`${w.folderName} on branch ${w.branch}`);
        }
        this.unlinkCopy(t, w);
      }
      t.worktrees = t.worktrees.filter((w) => !paths.has(w.folderPath));
      t.folders = t.folders.filter((f) => !paths.has(f));
      if (t.setup) t.setup = t.setup.filter((s) => removed.every((r) => r.name !== s.folderName));
      const kept = saved.length ? ` Its work is saved: ${saved.join(', ')}.` : '';
      (t.notices ||= []).push(
        `The owner removed ${names} from this crew member, so ${gone.length === 1 ? 'it is' : 'they are'} no longer part of this task. ${gone.length === 1 ? 'Your copy of it is gone: don\'t read, change or run commands in it, and don\'t open pull requests or merge for it.' : 'Your copies of them are gone: don\'t read, change or run commands in them, and don\'t open pull requests or merge for them.'}${kept} Carry on with the folders you still have. If the rest of the work needs ${names}, say so in one line and call finish with what is done.`,
      );
      this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: `${names} ${was} removed from this crew member, so this task goes on without ${gone.length === 1 ? 'it' : 'them'}.${kept}` });
      t.updatedAt = Date.now();
      if (wasWorking) this.queueTurn(t, () => this.taskTurn(t, 'Your turn was stopped while a repo was taken away. Carry on where you stopped.'));
    }
    this.store.changed();
  }

  /** A task about to be closed stops its turn (or the question it waits on) and lets the turn end first. */
  private async haltForClose(t: Task) {
    if (!this.running(t)) return;
    this.halt(t.id, 'deleted');
    await this.chains.get('task:' + t.id);
  }

  /** A file a task wrote in its own folder, for Open and Show in Finder. */
  taskFile(taskId: string, rel: string): string {
    const t = this.store.task(taskId);
    if (!inside(t.dir, rel)) throw new HttpError(400, 'That file is not in this task\'s folder');
    const file = path.resolve(t.dir, rel);
    if (!fs.existsSync(file)) throw new HttpError(404, 'That file is gone');
    return file;
  }

  /**
   * Resolves a file/path link clicked in a chat reply (relative path, bare filename, `file://` URL, or absolute path)
   * against the task's and/or project's allowed folders. Never opens anything outside those folders.
   */
  chatFile(ref: { href: string; projectId?: string; taskId?: string; groupId?: string }): { file: string; displayPath: string; size: number } {
    const raw = String(ref.href || '').trim();
    if (!raw) throw new HttpError(400, 'No file path was given');
    let cleaned = raw.split('#')[0].split('?')[0].trim();
    if (!cleaned) throw new HttpError(400, 'No file path was given');
    if (/^file:/i.test(cleaned)) {
      try {
        cleaned = fileURLToPath(cleaned);
      } catch {
        cleaned = cleaned.replace(/^file:\/\/(?:localhost)?/i, '');
        try { cleaned = decodeURIComponent(cleaned); } catch {}
      }
    } else {
      try { cleaned = decodeURIComponent(cleaned); } catch {}
    }

    const candidates = [cleaned];
    // Strip trailing :line or :line:col (e.g. src/foo.ts:42:10) as a fallback if the exact path does not exist.
    const lineMatch = /^(.+?):\d+(?::\d+)?$/.exec(cleaned);
    if (lineMatch && !/^[a-z]$/i.test(lineMatch[1])) candidates.push(lineMatch[1]);

    const roots: string[] = [];
    const seenRoots = new Set<string>();
    const addRoot = (dir: string | undefined) => {
      if (!dir || !fs.existsSync(dir)) return;
      const key = realPath(dir);
      if (seenRoots.has(key)) return;
      seenRoots.add(key);
      roots.push(dir);
    };
    const removedWorktrees: { from: string; to: string }[] = [];

    if (ref.taskId) {
      const t = this.data.tasks.find((x) => x.id === ref.taskId);
      if (t) {
        addRoot(t.dir);
        for (const w of t.worktrees) {
          if (!w.removed && fs.existsSync(w.path)) addRoot(w.path);
          else if (w.path && w.folderPath) removedWorktrees.push({ from: w.path, to: w.folderPath });
          addRoot(w.folderPath);
        }
        const tp = this.data.projects.find((x) => x.id === t.projectId);
        if (tp) for (const f of tp.folders) addRoot(f.path);
      }
    }
    if (ref.projectId) {
      const p = this.data.projects.find((x) => x.id === ref.projectId);
      if (p) for (const f of p.folders) addRoot(f.path);
    }
    if (ref.groupId) {
      const g = (this.data.groups || []).find((x) => x.id === ref.groupId);
      if (g) {
        for (const mid of g.members) {
          const mp = this.data.projects.find((x) => x.id === mid);
          if (mp) for (const f of mp.folders) addRoot(f.path);
        }
      }
    }

    const label = path.basename(candidates[candidates.length - 1]) || raw;
    if (!roots.length) throw new HttpError(404, `Couldn't find ${label} — this chat has no folders`);

    const isAbs = (p: string) => path.isAbsolute(p) || /^[a-z]:[\\/]/i.test(p);
    const statFile = (file: string): number | null => {
      try {
        const st = fs.statSync(file);
        return st.isFile() ? st.size : null;
      } catch {
        return null;
      }
    };

    let sawOutsideAbs = false;
    for (const cand of candidates) {
      if (isAbs(cand)) {
        const abs = path.resolve(cand);
        let inAllowed = false;
        for (const root of roots) {
          if (!inside(root, abs)) continue;
          inAllowed = true;
          const size = statFile(abs);
          if (size !== null) {
            const rel = path.relative(root, abs).replace(/\\/g, '/');
            return { file: abs, displayPath: rel || path.basename(abs), size };
          }
        }
        // If the task's worktree was removed after merging, map its path back onto the repo's folder.
        for (const rw of removedWorktrees) {
          const fromNorm = path.resolve(rw.from);
          if (abs === fromNorm || abs.startsWith(fromNorm + path.sep)) {
            const rel = path.relative(fromNorm, abs);
            const mapped = path.resolve(rw.to, rel);
            if (inside(rw.to, mapped)) {
              inAllowed = true;
              const size = statFile(mapped);
              if (size !== null) {
                return { file: mapped, displayPath: rel.replace(/\\/g, '/') || path.basename(mapped), size };
              }
            }
          }
        }
        if (!inAllowed) sawOutsideAbs = true;
        continue;
      }

      const normRel = cand.replace(/\\/g, '/').replace(/^\.\//, '');
      // 1. Direct lookup in each allowed root.
      for (const root of roots) {
        if (!inside(root, normRel)) continue;
        const full = path.resolve(root, normRel);
        const size = statFile(full);
        if (size !== null) return { file: full, displayPath: normRel, size };
      }

      // 2. Bounded search inside allowed roots when the link is a bare filename or partial subpath (e.g. 002_member_presets.sql).
      if (normRel && !normRel.startsWith('..') && !normRel.includes('/../')) {
        const hit = findFileInRoots(roots, normRel);
        if (hit) return hit;
      }
    }

    if (sawOutsideAbs) throw new HttpError(403, `That file is outside this project's folders`);
    throw new HttpError(404, `Couldn't find ${label} in this project's folders`);
  }

  /** doneBy's answer: merged, or closed without merging. */
  private settleBy(t: Task, how: string) {
    this.settle(t, /^Closed\b/.test(how) ? 'closed' : 'merged', how);
  }

  /**
   * Its work all went in (or its pull requests were closed): it stays Ready, marked merged, instead of resolving, so
   * a task with several pull requests or a follow-up one stays easy to find. Its copies go, as they did on Done; your
   * next message brings them back (reopen). It resolves when you say so, or after QUIET_RESOLVE_MS with nothing new.
   */
  private settle(t: Task, kind: 'merged' | 'closed', how: string) {
    if (t.status === 'done' || t.settled?.kind === kind) return;
    this.tidyCopies(t);
    const now = Date.now();
    t.status = 'ready';
    t.settled = { kind, at: now };
    t.question = undefined;
    how = how.replace(/[.!]+$/, '');
    t.line = how + '.';
    t.nextSteps = [{ ...MARK_DONE(false), recommended: true }];
    t.updatedAt = now;
    const p = this.store.project(t.projectId);
    p.pending.push(`Task "${t.title}" (${t.id}) is ${kind}: ${how}. It stays Ready until the owner resolves it.`);
    this.touch(p, t.title + ': ' + how.toLowerCase(), t);
    this.store.changed();
    this.checkScheduled();
    if (t.threadId) this.settleThread(t.threadId);
  }

  /**
   * Settled tasks with nothing new for QUIET_RESOLVE_MS resolve by themselves, without a notification. One you
   * reopened stays until you close it: you came back to it, so it's yours to close.
   */
  resolveQuiet() {
    const now = Date.now();
    for (const t of this.data.tasks) {
      if (t.status !== 'ready' || !t.settled || t.reopenedAt || t.busy || this.running(t)) continue;
      if (now - Math.max(t.settled.at, t.updatedAt, t.seenAt ?? 0) < this.quietResolveMs) continue;
      const how = (t.line || '').replace(/[.!]+$/, '').trim();
      t.autoResolved = true;
      this.markDone(t, how || 'Resolved', true);
    }
  }

  /**
   * The safety net for "Working" with nothing behind it. A task is working because a turn runs or waits its go, a
   * background job runs, a check-in is due, the app itself is doing a step for it, its copy is being made, or it
   * waits for another task to leave your folder. When none of that holds for
   * a while, something lost track of it: you get a card that says so and offers Continue, instead of dots for hours.
   */
  checkIdle(now = Date.now()) {
    for (const t of this.data.tasks) {
      const idle =
        t.status === 'working' && !t.question && !t.appStep && !t.waitingFor && !this.starting.has(t.id) && !(t.setup || []).some((s) => s.running) && !this.running(t) && !this.turnsLeft.has(t.id) && !this.jobs.runningFor(t.id).length && !this.checkIns.active(t.id);
      if (!idle) {
        this.idleSince.delete(t.id);
        continue;
      }
      const since = this.idleSince.get(t.id) ?? now;
      this.idleSince.set(t.id, since);
      if (now - since < this.idleWorkingMs) continue;
      this.idleSince.delete(t.id);
      console.log(`Idle: task ${t.id} said Working with nothing running; asked the owner to continue.`);
      this.setQuestion(t, { kind: 'error', text: 'Nothing is running on this task, though it still said Working. Continue picks it up where it stopped.', options: ['Continue'] });
    }
    for (const id of [...this.idleSince.keys()]) if (!this.data.tasks.some((t) => t.id === id)) this.idleSince.delete(id);
  }

  /** finished: it became Done by finishing (nothing to merge), so its next steps stay. Merged or closed, they're moot. */
  private markDone(t: Task, how: string, finished = false, quiet = false) {
    this.tidyCopies(t);
    // Its temporary files go too, once a turn that is still ending has ended. Reopened, it gets a fresh scratch folder.
    void (this.chains.get('task:' + t.id) || Promise.resolve()).then(() => t.status === 'done' && this.removeScratch(t));
    t.status = 'done';
    delete t.reopenedAt;
    delete t.settled;
    t.question = undefined;
    how = how.replace(/[.!]+$/, '');
    t.line = how + '.';
    if (!finished) delete t.nextSteps;
    const now = Date.now();
    t.updatedAt = now;
    const p = this.store.project(t.projectId);
    const routine = t.routineId ? (this.data.routines || []).find((r) => r.id === t.routineId) : undefined;
    const isQuiet = !!(quiet && routine && routine.notify !== 'always');
    if (isQuiet) {
      t.quiet = true;
      t.seenAt = now;
    }
    if (t.routineId) {
      this.routines.recordFinished(t.routineId, t.id, isQuiet ? 'quiet' : 'done', how);
    }
    if (!isQuiet) {
      p.pending.push(`Task "${t.title}" (${t.id}) is resolved: ${how}.`);
      this.touch(p, t.title + ': ' + how.toLowerCase(), t);
    }
    this.store.changed();
    this.checkScheduled();
    this.startWaiting();
    if (t.threadId) this.settleThread(t.threadId);
    this.handProgress(t);
  }

  /** removeCopies in the background. It still runs git (saving work, removing the copy), so idle() waits for it. */
  private tidyCopies(t: Task) {
    void this.loosely(this.removeCopies(t).then(() => this.store.changed()));
  }

  /** A task ended: its copies go, after its work is saved on its branch. Merged branches go too, unless you keep them. */
  private async removeCopies(t: Task) {
    const p = this.data.projects.find((x) => x.id === t.projectId);
    for (const w of t.worktrees.filter((x) => !x.merged && !x.removed && !x.inPlace)) {
      await saveWork(w, t.title, () => this.whoOf(t.projectId));
      w.branch = (await headBranch(w.path)) || w.branch || t.branch;
      await removeWorktree(w.folderPath, w.path);
      w.removed = true;
      this.unlinkCopy(t, w);
      if (p && !p.keepMergedBranches) await deleteMergedBranchIn(w.folderPath, w.branch, w.baseBranch);
    }
    for (const w of t.worktrees.filter((x) => x.inPlace)) this.unlinkCopy(t, w);
    delete t.overlaps;
    for (const o of this.tasksOf(t.projectId)) if (o.overlaps) o.overlaps = o.overlaps.filter((x) => x.taskId !== t.id);
    for (const o of this.tasksOf(t.projectId)) if (o.overlaps && !o.overlaps.length) delete o.overlaps;
  }

  private removeScratch(t: Task) {
    try {
      this.scratch.remove(t.id);
    } catch (e) {
      console.error('[scratch]', t.id, e);
    }
  }

  /** The task folder's entry that pointed at a removed copy. */
  private unlinkCopy(t: Task, w: Worktree) {
    const link = path.join(t.dir, w.folderName);
    try {
      if (fs.lstatSync(link).isSymbolicLink()) unlinkDir(link);
    } catch {}
  }

  // ---------- pull requests ----------

  private meCache?: { at: number; me?: GitHubMe };
  /** Your GitHub account (for the noreply address), from gh's sign-in. Cached for 10 minutes; undefined when gh isn't signed in. */
  async githubMe(): Promise<GitHubMe | undefined> {
    if (this.meCache && Date.now() - this.meCache.at < 600_000) return this.meCache.me;
    let me: GitHubMe | undefined;
    // The fake engine (demo and tests) never calls GitHub.
    if (this.gh && this.engine.kind !== 'fake') me = await new GitHub('gh', ghFetch(this.gh)).me().catch(() => undefined);
    this.meCache = { at: Date.now(), me };
    return me;
  }

  /** The Commits as page: the project's setting, what each choice gives, and the identity in use. */
  async commitAsView(projectId: string): Promise<CommitAsView> {
    const p = this.store.project(projectId);
    const first = p.folders.find((f) => f.isGit);
    const [gitP, me] = await Promise.all([gitPerson(first?.path), this.githubMe()]);
    const r = resolveCommitAs(p.commitAs, gitP, me, { github: p.folders.some((f) => f.host === 'github'), refused: p.commitRefused });
    return { setting: p.commitAs || { use: 'git' }, git: gitP, ...r };
  }

  /** Who every commit in this project is by: the app's own and, through the environment, the agents'. */
  async commitWho(p: Project): Promise<CommitPerson> {
    const v = await this.commitAsView(p.id);
    return { name: v.current.name, email: v.current.email };
  }

  /** commitWho by project id; when the project is gone, your git settings in the folder (filled in the same way). */
  private async whoOf(projectId: string | undefined, folder?: string): Promise<CommitPerson> {
    const p = projectId ? this.data.projects.find((x) => x.id === projectId) : undefined;
    if (p) return this.commitWho(p);
    const { current } = resolveCommitAs(undefined, await gitPerson(folder), await this.githubMe());
    return { name: current.name, email: current.email };
  }

  /** Changes a project's Commits as, from the page or an agent. */
  async setCommitAs(projectId: string, value: unknown): Promise<CommitAsView> {
    const p = this.store.project(projectId);
    let v;
    try {
      v = cleanCommitAs(value);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    if (v.use === 'git') delete p.commitAs;
    else p.commitAs = v;
    delete p.commitRefused;
    this.store.changed();
    return this.commitAsView(projectId);
  }

  /** set_commit_identity: lets the agent change who the project commits as when the owner asks in chat. */
  private commitTool(p: Project): ToolSpec {
    return {
      name: 'set_commit_identity',
      description: "Change who commits in this project are by (author and committer), when the owner asks. git: the owner's git settings (the default). github: their GitHub name and private noreply address, which GitHub always accepts. custom: a name and email they give. Applies to the app's commits and to yours from your next command. Returns the identity now in use.",
      shape: {
        use: z.enum(['git', 'github', 'custom']),
        name: z.string().optional().describe('For custom: the name on commits'),
        email: z.string().optional().describe('For custom: the email on commits'),
      },
      run: async (a) => {
        try {
          const v = await this.setCommitAs(p.id, a);
          return `Commits in ${p.name} are now by ${v.current.name} <${v.current.email}>.` + (v.warn ? ' Note: ' + v.warn : '') + ' Commits made earlier keep their old author; amend them if the owner wants.';
        } catch (e) {
          return 'Could not change it: ' + (e as Error).message;
        }
      },
    };
  }

  /** Remembers that GitHub refused a push for the project's email, so Details shows a warning. */
  private notePushRefusal(p: Project, message: string, who: CommitPerson): string {
    if (!pushRefusedForEmail(message)) return message;
    p.commitRefused = who.email;
    this.store.changed();
    return message + ' GitHub refuses commits with a private email: in Details, Commits as, pick your GitHub private address, then open the pull request again.';
  }

  /** The host's API for a folder: gh's sign-in for GitHub, the saved token for Bitbucket. Undefined when there is neither. */
  private host(folder: Folder, hints?: HostHints): Promise<HostApi | undefined> {
    return hostFor(folder, this.secrets, this.fx, hints, this.gh);
  }

  private livePrs(): PullRequest[] {
    return this.data.prs.filter((r) => r.state === 'open' && r.number);
  }

  /**
   * Checks open pull requests now. force (the default: the refresh endpoint, the window coming back, opening,
   * pushing or merging) asks about every open one; the timer only asks about the ones that are due. A host that
   * is rate limiting us is skipped either way. A call while a check runs waits for one more check after it.
   */
  refreshPrs(force = true): Promise<void> {
    if (this.prRun) {
      this.prForce ||= force;
      return (this.prAgain ??= this.prRun.then(() => {
        this.prAgain = undefined;
        const f = this.prForce;
        this.prForce = false;
        return this.refreshPrs(f);
      }));
    }
    this.prRun = this.checkPrs(force).finally(() => {
      this.prRun = undefined;
      this.schedulePrs();
    });
    return this.prRun;
  }

  /** refreshPrs without waiting, after the app opened, pushed to or merged a pull request. */
  private checkPrsSoon() {
    void this.refreshPrs().catch(() => undefined);
  }

  private async checkPrs(force: boolean): Promise<void> {
    const live = this.livePrs();
    for (const id of this.prChecked.keys()) if (!live.some((r) => r.id === id)) this.prChecked.delete(id);
    const now = Date.now();
    const due = live.filter((pr) => {
      const h = this.hints[pr.host];
      if (h && h.until > now) return false;
      return force || dueAt(pr, this.prChecked.get(pr.id), h, this.prHasWebhook(pr)) <= now;
    });
    await pool(due, IN_FLIGHT, (pr) => this.checkPr(pr, true, force));
    await this.settleReady();
  }

  /**
   * Handles an E2E-sealed PR webhook nudge from Relay: immediately refreshes ONLY the matching PR(s) (and clears
   * their details cache so an open PR workspace updates right away), or links newly opened PRs on that repo.
   */
  async handlePrNudge(nudge: PrNudge): Promise<{ checked: number }> {
    const targetRepo = nudge.repo.toLowerCase();
    const repoMatches = (pr: PullRequest): boolean => {
      if (pr.host !== 'github') return false;
      const folder = this.data.projects.find((p) => p.id === pr.projectId)?.folders.find((f) => f.name === pr.folderName);
      return !!(folder?.owner && folder?.repo && `${folder.owner}/${folder.repo}`.toLowerCase() === targetRepo);
    };
    const live = this.livePrs().filter(repoMatches);
    const matched = live.filter((pr) => {
      if (nudge.prNumber !== undefined) return pr.number === nudge.prNumber;
      if (nudge.headSha) return pr.headSha === nudge.headSha;
      return true;
    });
    if (matched.length) {
      for (const pr of matched) this.prDetailCache.delete(pr.id);
      await pool(matched, IN_FLIGHT, (pr) => this.checkPr(pr, true, false));
      return { checked: matched.length };
    }
    // If a new PR was opened on a tracked repo (e.g. by hand or gh CLI), link Ready tasks right away.
    if (nudge.event === 'pull_request') {
      const tasks = this.data.tasks.filter((t) => {
        if (t.status !== 'ready') return false;
        const p = this.data.projects.find((x) => x.id === t.projectId);
        return !!p?.folders.some((f) => f.host === 'github' && f.owner && f.repo && `${f.owner}/${f.repo}`.toLowerCase() === targetRepo);
      });
      for (const t of tasks) await this.linkPrs(t).catch(() => undefined);
    }
    return { checked: 0 };
  }

  /**
   * Ready tasks with no open pull request, looked at again on every round: a pull request merged from the app, or on
   * the host while the task was still working, still makes it Done. Now and then (every LINK_EVERY) each also looks
   * for a pull request on its branch, such as another task's that it pushed to. Only merges count here: a closed one
   * makes a task Done when it closes (checkPr), not later, when the task may have carried on without it.
   */
  private async settleReady(): Promise<void> {
    const now = Date.now();
    for (const t of this.data.tasks.filter((x) => x.status === 'ready' && !x.settled && x.worktrees.some((w) => !w.merged && !w.inPlace))) {
      // Open ones are checked by checkPr; one pushed but never opened (untracked) is looked for on its branch here.
      if (this.running(t) || this.prsOf(t).some((r) => r.state === 'open')) continue;
      if (now - (this.prLinked.get(t.id) ?? -Infinity) >= LINK_EVERY) {
        this.prLinked.set(t.id, now);
        await this.linkPrs(t).catch(() => undefined);
      }
      const how = await this.doneBy(t).catch(() => null);
      if (how?.startsWith('Merged') && t.status === 'ready') this.settleBy(t, how);
      else await this.pruneSteps(t).catch(() => undefined);
    }
  }

  /** settle: tasks tracking it are made Done (or their steps pruned) when it changed. markReady does that itself. */
  /**
   * shown: someone is waiting on this check (you asked to check now, the app just pushed or merged, or a task is
   * settling), so its card shows a spinner and "Checking…" meanwhile. The timer's quiet checks don't.
   */
  private prCheckInFlight = new Map<string, Promise<void>>();

  private async checkPr(pr: PullRequest, settle = true, shown = false): Promise<void> {
    const running = this.prCheckInFlight.get(pr.id);
    if (running) await running;
    const job = (async () => {
      if (!shown) return this.checkPrInner(pr, settle);
      pr.checking = true;
      this.store.changed();
      try {
        await this.checkPrInner(pr, settle);
      } finally {
        delete pr.checking;
        this.store.changed();
      }
    })().finally(() => {
      if (this.prCheckInFlight.get(pr.id) === job) this.prCheckInFlight.delete(pr.id);
    });
    this.prCheckInFlight.set(pr.id, job);
    return job;
  }

  private async checkPrInner(pr: PullRequest, settle: boolean): Promise<void> {
    const p = this.data.projects.find((x) => x.id === pr.projectId);
    const folder = p?.folders.find((f) => f.name === pr.folderName);
    if (!p || !folder) return;
    this.prChecked.set(pr.id, Date.now());
    const api = await this.host(folder, this.hints[folder.host]).catch(() => undefined);
    if (!api) return;
    let r;
    try {
      r = await api.refresh(folder, pr.number!);
    } catch {
      return; // A rate limit already made the host wait (its hints); anything else is tried again next round.
    }
    if (pr.state !== 'open') return; // Merged from the app while we were asking.
    const { hostAutoMerge, ...fields } = r;
    let amChanged = false;
    if (fields.state !== 'open') {
      if (pr.autoMerge) {
        delete pr.autoMerge;
        amChanged = true;
      }
    } else if (hostAutoMerge !== undefined) {
      if (hostAutoMerge && (!pr.autoMerge || pr.autoMerge.mode !== 'host' || pr.autoMerge.method !== hostAutoMerge)) {
        pr.autoMerge = { mode: 'host', method: hostAutoMerge, headSha: fields.headSha || pr.headSha, armedAt: pr.autoMerge?.armedAt ?? Date.now() };
        amChanged = true;
      } else if (hostAutoMerge === null && pr.autoMerge?.mode === 'host') {
        delete pr.autoMerge;
        amChanged = true;
      }
    }
    // A new commit on a pull request autofix is working on: its fix is out (pushed some other way than open_pr).
    if (fields.headSha && pr.autofix?.state === 'fixing' && pr.autofix.sha && fields.headSha !== pr.autofix.sha) this.autofixPushed(pr);
    if (fields.state === pr.state && fields.checks === pr.checks) {
      const quiet = { base: fields.base || pr.base, draft: fields.draft ?? pr.draft, headSha: fields.headSha || pr.headSha, mergeable: fields.mergeable ?? pr.mergeable };
      if (amChanged || quiet.base !== pr.base || quiet.draft !== pr.draft || quiet.headSha !== pr.headSha || quiet.mergeable !== pr.mergeable) {
        Object.assign(pr, quiet, { updatedAt: Date.now() });
        this.store.changed();
      }
      await this.evaluateAutoMerge(pr);
      await this.considerAutofix(pr);
      return;
    }
    const prevChecks = pr.checks;
    const prevMergeable = pr.mergeable;
    const news = prNews(pr, fields.state, fields.checks);
    Object.assign(pr, fields, { updatedAt: Date.now() });
    if (fields.mergeable === undefined) delete pr.mergeable;
    if (news) {
      this.addMessage({ projectId: p.id, taskId: pr.taskId, role: 'system', text: news });
      p.pending.push(`"${pr.title}" ${news}`);
    }
    // Fire event-driven GitHub Loop routines when PR checks or review state transition.
    if (fields.state === 'open') {
      if (fields.checks === 'fail' && prevChecks !== 'fail') this.fireGithubEvent(p.id, pr, 'ci_failed');
      else if (fields.checks === 'pass' && prevChecks !== 'pass') this.fireGithubEvent(p.id, pr, 'pr_ready');
      if (fields.mergeable === 'blocked' && prevMergeable !== 'blocked') this.fireGithubEvent(p.id, pr, 'changes_requested');
    }
    // Every task tracking it: the one that opened it, and any that pushed to its branch.
    for (const t of settle ? this.data.tasks.filter((x) => prOfTask(pr, x.id)) : []) {
      if (news && t.id !== pr.taskId) this.addMessage({ projectId: p.id, taskId: t.id, role: 'system', text: news });
      if (t.status === 'done') continue;
      const how = await this.doneBy(t);
      if (how) this.settleBy(t, how);
      else {
        if (news) t.line = news;
        await this.pruneSteps(t);
      }
    }
    this.store.changed();
    if (pr.state === 'open') await this.evaluateAutoMerge(pr);
    await this.considerAutofix(pr);
  }

  /**
   * Whether a task's work is all settled now that a pull request was merged or closed: nothing open, and no repo
   * with changes that no pull request carries. Merged when any was merged, else closed without merging.
   */
  private async doneBy(t: Task): Promise<string | null> {
    if (this.running(t) || t.settled) return null;
    // Reopened, only pull requests merged or closed since then close it: the ones that closed it before don't again.
    const mine = this.prsOf(t).filter((r) => !t.reopenedAt || r.state === 'open' || r.state === 'untracked' || r.updatedAt > t.reopenedAt);
    if (!mine.length || mine.some((x) => x.state === 'open' || x.state === 'untracked')) return null;
    const left = await this.unmerged(t, true);
    if (left.prs.length || left.repos.length) return null;
    const merged = mine.find((x) => x.state === 'merged');
    return merged ? 'Merged on ' + merged.host : 'Closed without merging';
  }

  // ---------- memory ----------

  /** A note you typed in Memory: into a file when fileId is given, else among the older notes (older phone builds). */
  addNote(projectId: string, text: string, source = 'From you', fileId?: string): Note {
    this.store.project(projectId);
    if (!text.trim()) throw new HttpError(400, 'Type a note first');
    if (fileId) return this.memory.addNote(fileId, text, source);
    if (this.memory.same(projectId, text)) throw new HttpError(409, 'That’s already in memory');
    const n: Note = { id: newId('n'), projectId, text: text.trim(), source, status: 'kept', at: Date.now() };
    this.data.notes.push(n);
    this.store.changed();
    return n;
  }

  /** You changed a note's words in Memory, or moved it to another file (fileId; null takes it out of files). */
  editNote(id: string, text: string, move?: { projectId: string; fileId: string | null }): Note {
    const n = this.data.notes.find((x) => x.id === id);
    if (!n) throw new HttpError(404, 'That note was deleted');
    if (move) this.memory.moveNote(move.projectId, id, move.fileId);
    if (!text.trim()) {
      if (move) return n;
      throw new HttpError(400, 'Type a note first');
    }
    const same = this.memory.same(n.projectId, text);
    if (same && same.id !== n.id) throw new HttpError(409, 'That’s already in memory');
    n.text = text.trim();
    n.status = 'kept';
    n.unseen = false;
    delete n.was;
    delete n.changedAt;
    this.store.changed();
    return n;
  }

  /** You opened Memory: the New tags go. Older phone builds clear every note; the Mac clears only the older notes (unsorted), and files one by one. */
  seenNotes(projectId: string, unsortedOnly = false): void {
    let changed = false;
    for (const n of this.data.notes) if (n.projectId === projectId && n.unseen && (!unsortedOnly || !n.fileId)) (n.unseen = false), (changed = true);
    if (!unsortedOnly) for (const f of this.data.memoryFiles || []) if (f.projectId === projectId && f.unseen) (f.unseen = false), (changed = true);
    if (changed) this.store.changed();
  }

  /** Undo on a "Saved to memory" line: takes the save, change or removal back. */
  undoMemory(messageId: string): void {
    const m = this.data.messages.find((x) => x.id === messageId);
    const c = m?.memory;
    if (!m || !c) throw new HttpError(404, 'Nothing to undo');
    if (c.undone) return;
    const n = this.data.notes.find((x) => x.id === c.noteId);
    if (c.kind === 'saved') {
      this.data.notes = this.data.notes.filter((x) => x.id !== c.noteId);
      // A file the agent made for this note goes too, if nothing else went into it since.
      if (c.newFile && (this.data.memoryFiles || []).some((f) => f.id === c.newFile) && !this.memory.notesOf(c.newFile).length) this.memory.deleteFile(c.newFile);
    } else if (c.kind === 'updated') {
      if (!n) throw new HttpError(409, 'That note was deleted since');
      n.text = c.was || n.text;
      delete n.was;
      delete n.changedAt;
      n.unseen = false;
    } else if (!n && c.removed) {
      const back = { ...c.removed, unseen: false };
      // Its file was deleted since: it comes back among the project's older notes.
      if (back.fileId && !(this.data.memoryFiles || []).some((f) => f.id === back.fileId)) Object.assign(back, { fileId: undefined, projectId: m.projectId });
      this.data.notes.push(back);
    }
    c.undone = true;
    this.store.changed();
  }

  /** read_memory, search_memory, remember and forget, for leads, bots and tasks. Each change shows as a line in that chat. */
  private memoryTools(p: Project, t?: Task): ToolSpec[] {
    const where = { projectId: p.id, ...(t ? { taskId: t.id } : {}) };
    return this.memory.tools(p, t, (memory: MemoryChange) => this.addMessage({ ...where, role: 'memory', text: '', memory }));
  }

  /** read_skill, save_skill and delete_skill for reusable SKILL.md playbooks. */
  private skillTools(p: Project, t?: Task): ToolSpec[] {
    const where = { projectId: p.id, ...(t ? { taskId: t.id } : {}) };
    return this.skills.tools(p, (note) => this.addMessage({ ...where, role: 'system', text: note }));
  }

  /** "Sort into files" on Memory: an agent groups the older notes into files. Its grouping waits for the owner. */
  async sortMemory(projectId: string): Promise<void> {
    const p = this.store.project(projectId);
    if (!this.memory.lib(p.id).unsorted.length) throw new HttpError(400, 'There are no notes to sort');
    if (p.memorySort?.state === 'working') return;
    p.memorySort = { state: 'working', files: [], at: Date.now() };
    this.store.changed();
    void (async () => {
      let files: SortedFile[] | null = null;
      try {
        const agent: AgentId = p.agent || 'claude';
        const res = await this.engine.run({
          role: 'lead',
          agent,
          agentKey: await this.agents?.key(agent),
          prompt: this.memory.sortPrompt(p),
          cwd: this.leadHome(p),
          extraDirs: [],
          model: p.model,
          effort: 'low',
          system: this.memory.sortSystem(),
          tools: [this.memory.sortTool(p, (f) => (files = f))],
          disallowedTools: [],
          apiKey: await this.secrets.get('claude'),
          canUseTool: async () => ({ allow: false, message: 'Only sort the notes, with propose_memory_files.' }),
          onText: () => {},
          onStep: () => {},
          signal: new AbortController().signal,
        });
        if (!this.data.projects.includes(p) || p.memorySort?.state !== 'working') return;
        p.memorySort = files ? { state: 'ready', files, at: Date.now() } : { state: 'failed', error: res.error || 'The agent didn’t hand back any files.', files: [], at: Date.now() };
      } catch (e) {
        if (p.memorySort?.state === 'working') p.memorySort = { state: 'failed', error: (e as Error).message, files: [], at: Date.now() };
      }
      this.store.changed();
    })();
  }

  /** You accepted the grouping, maybe after changing it: the notes move into files and the flat list is gone. */
  acceptSort(projectId: string, files: unknown): void {
    const p = this.store.project(projectId);
    this.memory.applySort(p.id, files ?? p.memorySort?.files);
    delete p.memorySort;
    this.store.changed();
  }

  discardSort(projectId: string): void {
    const p = this.store.project(projectId);
    delete p.memorySort;
    this.store.changed();
  }

  keepNote(id: string): void {
    const n = this.data.notes.find((x) => x.id === id);
    if (!n) throw new HttpError(404, 'No such note');
    n.status = 'kept';
    this.store.changed();
  }

  dropNote(id: string): void {
    this.data.notes = this.data.notes.filter((x) => x.id !== id);
    this.store.changed();
  }

  // ---------- images ----------

  private imageRules(p: Project): string {
    if (!p.images || !this.makers || !imagesOn()) return '';
    return `\n\nImages: you have make_image, which draws with the image maker the owner picked in Settings. Use it when the owner asks for an image, icon, illustration, mockup or other visual, or when the work needs one. Write a detailed prompt: subject, style, colours, composition and any exact text to show. The owner sees the image in the chat as soon as it is made, so do not paste its path as a link; describe it in a line and ask what to change. To use it in a repo, copy the file from the path it returns.`;
  }

  /** make_image for a project that has images switched on. `roots` are the folders reference images may come from. */
  private imageTools(p: Project, where: { projectId: string; taskId?: string }, roots: string[]): ToolSpec[] {
    if (!p.images || !this.makers || !imagesOn()) return [];
    return [
      {
        name: 'make_image',
        description:
          `Make one image: icons, illustrations, mockups, photos, posters. The owner's chosen image maker draws it (an online service or a model on their ${MAC}). Shows the image in the chat and returns its file path. Online makers take up to a couple of minutes; a model on the ${MAC} can take several.`,
        shape: {
          prompt: z.string().describe('A detailed description: subject, style, colours, composition, and any exact text to show'),
          size: z.enum(['square', 'landscape', 'portrait']).optional().describe('Shape. Empty lets the model choose.'),
          reference_images: z.array(z.string()).max(5).optional().describe('Paths of up to 5 images to start from or match, such as an attached screenshot or an earlier result'),
        },
        run: async (a) => {
          const refs = (a.reference_images || []).map((r: string) => this.readableImage(r, [...roots, this.files.dirOf(p.id)]));
          const { msg, note } = await this.makeImage(p, where, String(a.prompt || ''), a.size, refs);
          const file = this.files.fileOf(p.id, msg.attachments![0].id, msg.attachments![0].name);
          const data = fs.readFileSync(file);
          // The agent sees what it made, so it can check it before replying, unless it is too big to send.
          return { text: `Made the image with ${msg.madeByName || 'the image maker'} and showed it to the owner in the chat. File: ${file}${note ? `\n${note}` : ''}`, ...(data.length < 3.5 * 1024 * 1024 ? { image: data.toString('base64'), mime: msg.attachments![0].mime } : {}) };
        },
      },
    ];
  }

  /** A reference image path, checked to be an image inside a folder the agent may read. */
  private readableImage(raw: string, roots: string[]): string {
    const real = (() => {
      try {
        return realPath(path.resolve(roots[0], raw));
      } catch {
        throw new Error(`${raw} does not exist.`);
      }
    })();
    if (!/\.(png|jpe?g|gif|webp)$/i.test(real)) throw new Error(`${path.basename(real)} is not a PNG, JPEG, GIF or WebP image.`);
    const inside = roots.some((r) => {
      try {
        const root = realPath(r);
        return real === root || real.startsWith(root + path.sep);
      } catch {
        return false;
      }
    });
    if (!inside) throw new Error(`${raw} is outside this project's folders.`);
    return real;
  }

  private async makeImage(p: Project, where: { projectId: string; taskId?: string }, prompt: string, size?: ImageSize, references?: string[], signal?: AbortSignal): Promise<{ msg: Message; note?: string }> {
    if (!this.makers) throw new Error('Images are not available.');
    const made = await this.makers.make(p, { prompt, size, references, signal });
    const ext = made.mime === 'image/gif' ? 'gif' : made.mime === 'image/jpeg' ? 'jpg' : made.mime === 'image/webp' ? 'webp' : 'png';
    const name = `image-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}.${ext}`;
    const file = await this.files.save(p.id, name, made.mime, (async function* () {
      yield made.data;
    })());
    const msg = this.addMessage({ ...where, role: 'image', text: prompt, attachments: [file], madeBy: made.madeBy, madeByName: made.madeByName });
    return { msg, note: made.note };
  }

  /** "Try again" on an image in the chat: the same prompt once more, shown under the first. */
  async retryImage(messageId: string): Promise<Message> {
    const m = this.data.messages.find((x) => x.id === messageId && x.role === 'image');
    if (!m) throw new HttpError(404, 'That image is gone.');
    const p = this.store.project(m.projectId);
    if (!this.makers) throw new HttpError(400, 'Images are not available.');
    try {
      return (await this.makeImage(p, { projectId: m.projectId, taskId: m.taskId }, m.text)).msg;
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  }

  /** The file of an image in the chat, for Show in Finder and Copy. */
  imageFile(messageId: string): string {
    const m = this.data.messages.find((x) => x.id === messageId && x.role === 'image');
    const a = m?.attachments?.[0];
    if (!m || !a) throw new HttpError(404, 'That image is gone.');
    return this.files.fileOf(m.projectId, a.id, a.name);
  }

  // ---------- artifacts ----------

  /** show_artifact for a lead, bot or task. `roots` are the folders a path may come from. */
  private artifactTool(p: Project, where: ArtifactWhere, roots: () => string[], canWrite: boolean): ToolSpec {
    return artifactTool(roots, async (a) => ({ app: !!(await this.showArtifact(p, where, a)).artifact?.app }), canWrite);
  }

  /**
   * Keeps the artifact with the chat's files and puts its card in the chat. An older one with the same title is marked old.
   * An App (shared/apps.ts) belongs to the bot, so its older versions in any of the bot's chats are marked old, and it keeps its icon.
   * Made in a group thread (where.groupId), an App belongs to the group instead: any crew member there updates the same App.
   */
  async showArtifact(p: Project, where: ArtifactWhere, a: ArtifactInput): Promise<Message> {
    const data = a.data;
    const file = await this.files.save(p.id, a.name, artifactMime(a.name), (async function* () {
      yield data;
    })());
    const { groupId, ...chat } = where;
    const owner = groupId || p.id;
    const ownChat = (m: Message) => m.role === 'artifact' && m.projectId === p.id && !m.groupId && m.text === a.title;
    const sameApp = (m: Message) => m.role === 'artifact' && !m.groupId && isApp(m) && m.text === a.title && appOwner(m) === owner;
    const wasApp = [...this.data.messages].reverse().find(sameApp);
    const app = a.kind === 'app' || (a.kind !== 'artifact' && (!!wasApp || !!a.live));
    for (const m of this.data.messages) {
      if (m.artifact?.old) continue;
      if ((ownChat(m) && (m.taskId || '') === (where.taskId || '')) || (app && sameApp(m))) m.artifact = { ...m.artifact, old: true };
    }
    const icon = app ? a.icon || wasApp?.artifact?.icon : undefined;
    const info = { ...(a.from ? { from: a.from } : {}), ...(app ? { app: true } : {}), ...(icon ? { icon } : {}), ...(app && groupId ? { groupId } : {}) };
    const msg = this.addMessage({ ...chat, role: 'artifact', text: a.title, attachments: [file], artifact: info });
    if (where.taskId) {
      const t = this.store.task(where.taskId);
      this.tell(p.id, app ? `Task "${t.title}" ${wasApp ? 'updated' : 'made'} the App "${a.title}".` : `Task "${t.title}" showed the owner "${a.title}".`);
    }
    return msg;
  }

  /** The kept file of an artifact in the chat, for Open in browser and Show in Finder. */
  artifactFile(messageId: string): string {
    const m = this.data.messages.find((x) => x.id === messageId && x.role === 'artifact');
    const a = m?.attachments?.[0];
    if (!m || !a) throw new HttpError(404, 'That artifact is gone.');
    return this.files.fileOf(m.projectId, a.id, a.name);
  }

  // ---------- live data stores ----------

  /** Whose live store an id names: a bot or project, or a group (its Apps' data). */
  private dataOwner(id: string): { id: string; setRev: (rev: number) => void; project?: Project } {
    const p = this.data.projects.find((x) => x.id === id);
    if (p) return { id: p.id, setRev: (rev) => (p.dataRev = rev), project: p };
    const g = this.groupList.find((x) => x.id === id);
    if (g) return { id: g.id, setRev: (rev) => (g.dataRev = rev) };
    throw new HttpError(404, 'No such bot or group');
  }

  /** Reads a bot's, project's or group's live JSON store (stored outside state.json). */
  readData(id: string): DataStoreSnapshot {
    return this.dataStores.get(this.dataOwner(id).id);
  }

  /** Direct edit from a live artifact (zero tokens). A bot hears about it on its next turn via pending. */
  mutateData(id: string, mutation: DataMutation): DataStoreSnapshot & { entryId: string; deduped?: boolean } {
    const o = this.dataOwner(id);
    const out = this.dataStores.mutate(o.id, mutation);
    if (!out.deduped) {
      o.setRev(out.snapshot.rev);
      if (o.project) this.tell(o.id, `In the live app store, the owner updated ${out.collection}: ${out.summary}.`);
      else this.store.changed();
      this.onDataChanged?.(o.id);
    }
    return { ...out.snapshot, entryId: out.entryId, ...(out.deduped ? { deduped: true } : {}) };
  }

  /** Undo on a live-data update line in chat. Restores that collection's previous value. */
  undoData(messageId: string): DataStoreSnapshot {
    const m = this.data.messages.find((x) => x.id === messageId);
    const c = m?.dataChange;
    if (!m || !c) throw new HttpError(404, 'Nothing to undo');
    const o = this.dataOwner(c.store || m.projectId);
    if (c.undone) return this.dataStores.get(o.id);
    const out = this.dataStores.undo(o.id, c.entryId);
    c.undone = true;
    o.setRev(out.snapshot.rev);
    this.store.changed();
    this.onDataChanged?.(o.id);
    return out.snapshot;
  }

  /** The group a task works for, when it is a bot's part in a group thread. */
  private groupOf(t: Task): Group | undefined {
    const th = t.threadId ? this.threadList.find((x) => x.id === t.threadId) : undefined;
    return th && this.groupList.find((x) => x.id === th.groupId);
  }

  /** In a group thread: the group's store (the default, where Apps made there keep data), the bot's own and its teammates'. */
  private dataScope(p: Project, t?: Task): DataScope | undefined {
    const g = t && this.groupOf(t);
    if (!g) return undefined;
    const mates = membersOf(g, this.data.projects).filter((b) => b.id !== p.id);
    return {
      default: 'group',
      stores: [
        { name: 'group', id: g.id, label: `the group "${g.name}"` },
        { name: 'mine', id: p.id, label: p.name },
        ...mates.map((b) => ({ name: b.name, id: b.id, label: b.name })),
      ],
    };
  }

  /**
   * Bots (personal crews): read_statement for statements the owner gave, and on a Mac its Calendar, Reminders, Notes
   * and Contacts (mac-apps.ts). A task asks the owner before changing those apps; the lead can't ask, so it only reads.
   */
  private lifeTools(p: Project, t?: Task): ToolSpec[] {
    if (p.kind !== 'bot') return [];
    const roots = () => [...(t ? this.writeRoots(t) : [this.leadHome(p)]), ...p.folders.map((f) => f.path), this.files.dirOf(p.id)];
    return [readStatementTool(roots), ...macAppTools({ osa: this.osa, platform: this.platform, confirm: t ? this.macConfirm(t) : undefined })];
  }

  /** The owner's OK before a crew changes one of the Mac's apps, as a permission card. "Allow for this task" covers that app's changes until the task ends. */
  private macConfirm(t: Task): MacConfirm {
    return async (key, text, detail) => {
      if (t.allowedTools?.includes(key)) return true;
      const answer = await this.ask(t, { kind: 'permission', text, options: ['Allow', ALLOW_FOR_TASK, 'Deny'], ...(detail ? { detail } : {}) });
      if (answer.startsWith(OWNER_REPLY_PREFIX)) return 'The owner did not allow that and replied instead: ' + answer.slice(OWNER_REPLY_PREFIX.length);
      if (answer === ALLOW_FOR_TASK) {
        (t.allowedTools ||= []).push(key);
        this.store.changed();
        return true;
      }
      return answer === 'Allow' ? true : "The owner said no, so nothing changed. Don't try again unless they ask.";
    };
  }

  private dataTools(p: Project, t?: Task): ToolSpec[] {
    return this.dataStores.tools(
      p,
      (out: MutateOutcome, storeId: string) => {
        this.dataOwner(storeId).setRev(out.snapshot.rev);
        this.addMessage({
          projectId: p.id,
          ...(t ? { taskId: t.id } : {}),
          role: 'data',
          text: '',
          dataChange: { entryId: out.entryId, collection: out.collection, summary: out.summary, rev: out.snapshot.rev, ...(storeId !== p.id ? { store: storeId } : {}) },
        });
        if (t) this.tell(p.id, `Task "${t.title}" updated live data "${out.collection}": ${out.summary}.`);
        // A teammate changed this bot's data from a group: the bot hears it on its next turn.
        const mate = storeId !== p.id && this.data.projects.find((x) => x.id === storeId);
        if (mate) this.tell(mate.id, `${p.name} changed your live data "${out.collection}" from a group: ${out.summary}.`);
        this.onDataChanged?.(storeId);
      },
      this.dataScope(p, t),
    );
  }

  /** For a task in a group thread: the Apps it can use there, whose data each keeps, and the group's store. */
  private groupAppLines(p: Project, t: Task): string {
    const g = this.groupOf(t);
    if (!g) return '';
    const msgs = this.data.messages;
    const own = groupApps(msgs, g.id).map((x) => `"${x.m.text}"`);
    const crew = membersOf(g, this.data.projects).map((b) => ({ b, apps: botApps(msgs, b.id).map((x) => `"${x.m.text}"`) })).filter((c) => c.apps.length);
    return `

Apps in this group. An App you make here (show_artifact) belongs to the group: its page reads the group's live data, and data_read/data_write use the group's store unless you pass store. Pass store "mine" for your own data, or a teammate's name to read theirs. Change a teammate's data only when the owner asks.
- The group's Apps: ${own.join(', ') || 'none yet'}${crew.map((c) => `\n- ${c.b.id === p.id ? 'Yours' : c.b.name + "'s"}: ${c.apps.join(', ')}`).join('')}${this.dataStores.promptLines(g.id, `the group "${g.name}"`)}`;
  }

  private tell(projectId: string, line: string) {
    const p = this.data.projects.find((x) => x.id === projectId);
    if (!p) return;
    p.pending.push(line);
    // Keep the newest news only, so a long sorting session doesn't make one huge message.
    if (p.pending.length > 40) p.pending.splice(0, p.pending.length - 40);
    this.store.changed();
  }

  // ---------- unread badges ----------

  /** You looked at this chat (it was open with the window in front). */
  seenProject(id: string): void {
    const p = this.store.project(id);
    const now = Date.now();
    p.seenAt = now;
    delete p.unread;
    // A plain chat (no repo) is where its tasks' work shows, and they have no page of their own to open: looking at
    // the chat sees them, so their Ready ping goes and nothing keeps counting them.
    for (const t of chatSeesTasks(p, this.data.tasks)) t.seenAt = now;
    this.store.changed();
  }

  /** Mark as unread: a dot on its row until it is opened again. Nothing about what was read changes. */
  markUnread(id: string): void {
    const x = this.store.data.projects.find((p) => p.id === id) || this.group(id);
    x.unread = true;
    this.store.changed();
  }

  /** You opened this task or its review. */
  seenTask(id: string): void {
    const t = this.store.task(id);
    t.seenAt = Date.now();
    this.store.changed();
  }

  // ---------- queued prompts & interject ----------

  private seenIdempotencyKey(key?: string): boolean {
    if (!key) return false;
    if (this.seenKeys.has(key)) return true;
    this.seenKeys.add(key);
    if (this.seenKeys.size > 500) {
      const first = this.seenKeys.values().next().value;
      if (first !== undefined) this.seenKeys.delete(first);
    }
    return false;
  }

  private enqueuePrompt(item: Omit<QueuedPrompt, 'id' | 'createdAt'>): QueuedPrompt {
    const q: QueuedPrompt = { ...item, id: newId('qp'), createdAt: Date.now() };
    (this.data.queued ||= []).push(q);
    this.store.changed();
    this.store.keepNow('queued', q);
    return q;
  }

  private nextQueued(projectId: string, taskId?: string): QueuedPrompt[] {
    return (this.data.queued || []).filter((q) => q.projectId === projectId && (q.taskId || undefined) === taskId && q.kind === 'next' && !q.paused);
  }

  private pauseQueued(projectId: string, taskId?: string): void {
    let changed = false;
    for (const q of this.data.queued || []) {
      if (q.projectId === projectId && (q.taskId || undefined) === taskId && q.kind === 'next' && !q.paused) {
        q.paused = true;
        changed = true;
      }
    }
    if (changed) this.store.changed();
  }

  /** Drains all non-paused 'next' queued items for a lead into one combined follow-up turn. */
  private drainLeadQueue(p: Project): boolean {
    const list = this.nextQueued(p.id, undefined);
    if (!list.length) return false;
    const ids = new Set(list.map((q) => q.id));
    this.data.queued = (this.data.queued || []).filter((q) => !ids.has(q.id));
    let files: AttachedFile[] = [];
    const msgs: Message[] = [];
    for (const q of list) {
      let qFiles: AttachedFile[] = [];
      try {
        qFiles = this.files.resolve(p.id, q.attachments || []);
      } catch {}
      files = files.concat(qFiles);
      msgs.push(this.addMessage({ projectId: p.id, role: 'user', text: q.text, delivery: 'queued', ...attachedTo(qFiles) }));
    }
    const combined = list.map((q) => q.text).filter((s) => s.trim()).join('\n\n');
    this.touch(p, combined || files.map((f) => f.name).join(', '));
    this.queueLead(p, async () => {
      const until = this.usage?.limited(p.agent || 'claude');
      if (until && !this.waitingIn(p.id).length) {
        for (const m of msgs) m.waiting = true;
        return this.block(p, { agent: p.agent || 'claude', why: 'limit', resetAt: until });
      }
      if (this.waitingIn(p.id).length || !(await this.canRun(p))) {
        for (const m of msgs) m.waiting = true;
        this.store.changed();
        if (await this.canRun(p)) return this.release(p);
        return this.block(p, { agent: p.agent || 'claude', why: this.offWhy(p) });
      }
      await this.leadTurn(p, combined + attachmentNote(files), files, undefined, msgs);
    });
    return true;
  }

  /** Drains all non-paused 'next' queued items for a task into one combined follow-up turn. */
  private drainTaskQueue(t: Task): boolean {
    const list = this.nextQueued(t.projectId, t.id);
    if (!list.length) return false;
    const ids = new Set(list.map((q) => q.id));
    this.data.queued = (this.data.queued || []).filter((q) => !ids.has(q.id));
    let files: AttachedFile[] = [];
    const msgs: Message[] = [];
    for (const q of list) {
      let qFiles: AttachedFile[] = [];
      try {
        qFiles = this.files.resolve(t.projectId, q.attachments || []);
      } catch {}
      files = files.concat(qFiles);
      msgs.push(this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'user', text: q.text, delivery: 'queued', ...attachedTo(qFiles) }));
    }
    const combined = list.map((q) => q.text).filter((s) => s.trim()).join('\n\n');
    const wasDone = t.status === 'done';
    const settled = t.status === 'ready' ? t.settled : undefined;
    if (settled) {
      this.askedAfterReady.set(t.id, { status: 'ready', line: t.line, settled, reopenedAt: t.reopenedAt });
      delete t.settled;
    }
    t.question = undefined;
    t.status = 'working';
    this.store.changed();
    this.queueTurn(t, async () => {
      const prefix = wasDone || settled ? await this.reopen(t, !!settled) : '';
      await this.taskTurn(t, prefix + combined + attachmentNote(files), files, msgs);
    });
    return true;
  }

  private interjectLead(p: Project, text: string, files: AttachedFile[]) {
    this.halt('lead:' + p.id, 'interjected');
    this.touch(p, text || files.map((f) => f.name).join(', '));
    this.queueLead(p, async () => {
      const msg = this.addMessage({ projectId: p.id, role: 'user', text, delivery: 'queued', ...attachedTo(files) });
      await this.leadTurn(p, `[The owner interjected while you were working:]\n${text}${attachmentNote(files)}`, files, undefined, [msg]);
    });
  }

  private interjectTask(t: Task, text: string, files: AttachedFile[]) {
    this.halt(t.id, 'interjected');
    t.question = undefined;
    t.status = 'working';
    this.store.changed();
    this.queueTurn(t, async () => {
      const msg = this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'user', text, delivery: 'queued', ...attachedTo(files) });
      await this.taskTurn(t, `[The owner interjected while you were working:]\n${text}${attachmentNote(files)}`, files, [msg]);
    });
  }

  editQueued(id: string, text: string): QueuedPrompt {
    const q = (this.data.queued || []).find((x) => x.id === id);
    if (!q) throw new HttpError(404, 'No such queued message');
    const clean = text.trim();
    if (!clean && !(q.attachments?.length)) throw new HttpError(400, 'Type a message first');
    q.text = clean;
    this.store.changed();
    return q;
  }

  cancelQueued(id: string): { ok: true } {
    const before = (this.data.queued || []).length;
    this.data.queued = (this.data.queued || []).filter((x) => x.id !== id);
    if (this.data.queued.length === before) throw new HttpError(404, 'No such queued message');
    this.store.changed();
    return { ok: true };
  }

  /** Promotes a queued prompt to run right now, interjecting mid-turn if the agent is currently busy. */
  sendQueuedNow(id: string): { ok: true } {
    const q = (this.data.queued || []).find((x) => x.id === id);
    if (!q) throw new HttpError(404, 'No such queued message');
    this.data.queued = (this.data.queued || []).filter((x) => x.id !== id);
    this.store.changed();
    if (q.taskId) {
      const t = this.store.task(q.taskId);
      this.sendTask(t.id, q.text, undefined, q.attachments, { mode: 'interrupt' });
    } else {
      const p = this.store.project(q.projectId);
      this.sendLead(p.id, q.text, q.attachments, { mode: 'interrupt' });
    }
    return { ok: true };
  }

  /** Unpauses queued prompts for a chat and drains them immediately if the agent is idle. */
  resumeQueue(projectId: string, taskId?: string): { ok: true } {
    const p = this.store.project(projectId);
    const t = taskId ? this.store.task(taskId) : undefined;
    let unpaused = false;
    for (const q of this.data.queued || []) {
      if (q.projectId === projectId && (q.taskId || undefined) === taskId && (q.paused || q.kind === 'paused')) {
        q.paused = false;
        if (q.kind === 'paused') q.kind = 'next';
        unpaused = true;
      }
    }
    if (unpaused) this.store.changed();
    if (t) {
      if (!this.running(t)) this.drainTaskQueue(t);
    } else if (!this.leadRunning(p)) {
      this.drainLeadQueue(p);
    }
    return { ok: true };
  }

  /** Schedules a prompt to run at a time, after another task finishes, or saved paused until resumed. */
  schedulePrompt(input: {
    projectId: string;
    taskId?: string;
    text: string;
    attachments?: unknown;
    kind: 'scheduled' | 'after_task' | 'paused';
    runAt?: number;
    afterTaskId?: string;
  }): QueuedPrompt {
    const p = this.store.project(input.projectId);
    if (input.taskId) {
      const t = this.store.task(input.taskId);
      if (t.projectId !== p.id) throw new HttpError(400, 'Task does not belong to that project');
    }
    const files = this.files.resolve(p.id, input.attachments);
    const clean = String(input.text || '').trim();
    if (!clean && !files.length) throw new HttpError(400, 'Type a message first');
    if (input.kind === 'scheduled') {
      const at = Number(input.runAt);
      if (!Number.isFinite(at) || at <= 0) throw new HttpError(400, 'Pick a time to run this prompt');
      const q = this.enqueuePrompt({ projectId: p.id, ...(input.taskId ? { taskId: input.taskId } : {}), text: clean, ...attachedTo(files), kind: 'scheduled', runAt: at });
      if (at <= Date.now()) this.checkScheduled();
      return q;
    }
    if (input.kind === 'after_task') {
      const depId = String(input.afterTaskId || '');
      const dep = this.data.tasks.find((x) => x.id === depId && x.projectId === p.id);
      if (!dep) throw new HttpError(404, 'No such task to wait for');
      const q = this.enqueuePrompt({ projectId: p.id, ...(input.taskId ? { taskId: input.taskId } : {}), text: clean, ...attachedTo(files), kind: 'after_task', afterTaskId: dep.id });
      if (dep.status === 'ready' || dep.status === 'done') this.checkScheduled();
      return q;
    }
    return this.enqueuePrompt({ projectId: p.id, ...(input.taskId ? { taskId: input.taskId } : {}), text: clean, ...attachedTo(files), kind: 'paused', paused: true });
  }

  /** Fires any due scheduled or after_task queued prompts, plus due recurring routines. Safe to call repeatedly. */
  checkScheduled(now = Date.now()): void {
    if (this.isDraining?.()) return;
    this.checkRoutines(now);
    const list = this.data.queued || [];
    if (!list.length) return;
    const due: QueuedPrompt[] = [];
    let changed = false;
    for (const q of list) {
      if (q.paused) continue;
      if (q.kind === 'scheduled' && typeof q.runAt === 'number' && q.runAt <= now) {
        due.push(q);
      } else if (q.kind === 'after_task' && q.afterTaskId) {
        const dep = this.data.tasks.find((x) => x.id === q.afterTaskId);
        if (!dep) {
          // Dependency task was deleted: park it paused rather than silently dropping the owner's prompt.
          q.kind = 'paused';
          q.paused = true;
          delete q.afterTaskId;
          changed = true;
        } else if (dep.status === 'ready' || dep.status === 'done') {
          due.push(q);
        }
      }
    }
    if (changed) this.store.changed();
    if (!due.length) return;
    const ids = new Set(due.map((q) => q.id));
    this.data.queued = list.filter((q) => !ids.has(q.id));
    this.store.changed();
    for (const q of due) {
      try {
        if (q.taskId) {
          if (this.data.tasks.some((x) => x.id === q.taskId)) this.sendTask(q.taskId, q.text, undefined, q.attachments);
        } else if (this.data.projects.some((x) => x.id === q.projectId)) {
          this.sendLead(q.projectId, q.text, q.attachments);
        }
      } catch (e) {
        console.error('[scheduled prompt]', q.id, e);
      }
    }
  }

  private schedulePromptTool(projectId: string, taskId?: string): ToolSpec {
    return {
      name: 'schedule_prompt',
      description:
        'Schedule a follow-up prompt to run later in this chat: after a delay (in_minutes), at an ISO timestamp (run_at_iso), after another task finishes (after_task_id), or saved paused for the owner to run when ready. Use whenever the owner asks to check something later or run something after another task.',
      shape: {
        text: z.string().describe('The prompt to send when triggered'),
        in_minutes: z.number().positive().optional().describe('Minutes from now to run it, e.g. 30'),
        run_at_iso: z.string().optional().describe('ISO 8601 timestamp when it should run'),
        after_task_id: z.string().optional().describe('Task id in this project to wait for until Ready or Resolved'),
        paused: z.boolean().optional().describe('Save paused in the queue tray without a timer'),
      },
      run: async (a) => {
        if (a.after_task_id) {
          const q = this.schedulePrompt({ projectId, taskId, text: a.text, kind: 'after_task', afterTaskId: a.after_task_id });
          const dep = this.data.tasks.find((x) => x.id === a.after_task_id);
          return `Scheduled (${q.id}): will run after "${dep?.title || a.after_task_id}" finishes.`;
        }
        if (a.paused) {
          const q = this.schedulePrompt({ projectId, taskId, text: a.text, kind: 'paused' });
          return `Saved paused (${q.id}) in the queue tray.`;
        }
        const runAt = typeof a.in_minutes === 'number' ? Date.now() + Math.round(a.in_minutes * 60_000) : a.run_at_iso ? Date.parse(a.run_at_iso) : NaN;
        if (!Number.isFinite(runAt)) return 'Give in_minutes, run_at_iso, after_task_id, or paused: true.';
        const q = this.schedulePrompt({ projectId, taskId, text: a.text, kind: 'scheduled', runAt });
        return `Scheduled (${q.id}) for ${resetLabel(runAt)}.`;
      },
    };
  }

  /** Evaluates all enabled routines and starts tasks for any that are due. */
  checkRoutines(now = Date.now()): void {
    const due = this.routines.collectDue(
      now,
      (taskId) => {
        const t = this.data.tasks.find((x) => x.id === taskId);
        return !!t && (t.status === 'working' || t.status === 'needs');
      },
      {
        limitedUntil: (agent) => this.usage?.limited(agent),
        isNearLimit: (agent) => {
          const u = this.data.usage?.[agent];
          if (!u) return false;
          if (u.warnUntil && u.warnUntil > now) return true;
          return (u.session?.pct ?? 0) >= 90 || (u.week?.pct ?? 0) >= 90;
        },
      },
    );
    for (const item of due) {
      void this.fireRoutine(item.routine, item.scheduledFor, item.lateByMs).catch((e) => {
        console.error('[routine]', item.routine.id, e);
      });
    }
    void this.life.tick(now).catch((e) => console.error('[life-trigger]', e));
  }

  /** Runs a routine immediately (manual "Run now" button), bypassing schedule and quota guards. */
  async runRoutineNow(id: string): Promise<Task> {
    const r = this.routines.get(id);
    return this.fireRoutine(r, Date.now(), 0);
  }

  /** Fires any enabled GitHub event Loop routines matching a PR state transition. */
  private fireGithubEvent(projectId: string, pr: PullRequest, event: RoutineGithubEvent): void {
    const list = this.routines.matchingGithub(projectId, pr.folderName, event);
    for (const r of list) {
      if (r.lastTaskId && this.isTaskOpen(r.lastTaskId)) continue;
      const context = `[GitHub event: ${event} on ${pr.folderName}${pr.number ? ' #' + pr.number : ''}${pr.branch ? ' (' + pr.branch + ')' : ''}${pr.url ? ' · ' + pr.url : ''}]\n\n`;
      void this.fireRoutine(r, Date.now(), 0, context).catch((e) => console.error('[routine-github]', r.id, e));
    }
  }

  /**
   * Fires a webhook-triggered routine by its secret token (the local endpoint and the Relay both send it).
   * A routine id alone starts nothing; when the Relay names one, it must be the routine the token belongs to.
   */
  async fireWebhook(opts: { token?: string; routineId?: string; event?: string; body?: string }): Promise<{ routineId: string; taskId?: string; skipped?: boolean }> {
    const byToken = opts.token ? this.routines.findByWebhookToken(opts.token) : undefined;
    const r = byToken && (!opts.routineId || byToken.id === opts.routineId) ? byToken : undefined;
    if (!r) throw new HttpError(404, 'No matching enabled webhook routine');
    if (r.lastTaskId && this.isTaskOpen(r.lastTaskId)) return { routineId: r.id, skipped: true };
    const snippet = opts.body ? `\nPayload:\n${opts.body.slice(0, 8000)}` : '';
    const prefix = `[Webhook event${opts.event ? `: ${opts.event}` : ''} received at ${new Date().toISOString()}]${snippet}\n\n`;
    const t = await this.fireRoutine(r, Date.now(), 0, prefix);
    return { routineId: r.id, taskId: t.id };
  }

  private isTaskOpen(taskId: string): boolean {
    const t = this.data.tasks.find((x) => x.id === taskId);
    return !!t && (t.status === 'working' || t.status === 'needs');
  }

  private async fireRoutine(r: Routine, scheduledFor: number, lateByMs: number, eventPrefix = ''): Promise<Task> {
    const p = this.store.project(r.projectId);
    const lateNote =
      !eventPrefix && lateByMs > 5 * 60_000
        ? `[Scheduled for ${resetLabel(scheduledFor)}; running late at ${resetLabel(Date.now())} after the ${MAC} woke.]\n\n`
        : '';
    const t = await this.startTask(p, {
      title: r.name,
      brief: eventPrefix + lateNote + r.prompt,
      routineId: r.id,
      readOnly: r.readOnly,
    });
    this.routines.recordStarted(r.id, t.id, scheduledFor, lateByMs);
    return t;
  }

  /**
   * Whether a crew may watch this folder: it is one of the crew's folders (or inside one), or the owner named it in
   * this chat lately (its name or path in one of their last messages), so a crew never picks a folder by itself.
   */
  private ownerNamedFolder(p: Project, abs: string): boolean {
    const inside = (dir: string) => {
      const rel = path.relative(dir, abs);
      return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
    };
    if (p.folders.some((f) => inside(f.path))) return true;
    const name = path.basename(abs).toLowerCase();
    const home = os.homedir();
    const spellings = [abs.toLowerCase(), name, ...(abs.startsWith(home + path.sep) ? ['~' + abs.slice(home.length).toLowerCase()] : [])].filter((s) => s.length >= 3);
    const said = this.data.messages.filter((m) => m.projectId === p.id && !m.taskId && m.role === 'user').slice(-30);
    return said.some((m) => {
      const text = m.text.toLowerCase();
      return spellings.some((s) => text.includes(s));
    });
  }

  private routineTools(p: Project): ToolSpec[] {
    const scheduleShape = {
      kind: z.enum(['daily', 'weekdays', 'weekly', 'monthly', 'interval']).describe('Recurrence kind'),
      hour: z.number().int().min(0).max(23).optional().describe('Hour of day (0-23) in local time for daily, weekdays, weekly, monthly'),
      minute: z.number().int().min(0).max(59).optional().describe('Minute of hour (0-59), defaults to 0'),
      days_of_week: z.array(z.number().int().min(0).max(6)).optional().describe('For weekly: 0=Sun, 1=Mon ... 6=Sat'),
      day_of_month: z.number().int().min(1).max(31).optional().describe('For monthly: day of month (1-31)'),
      every_minutes: z.number().int().min(15).max(10080).optional().describe('For interval: repeat every N minutes (min 15)'),
      timezone: z.string().optional().describe(`IANA timezone, e.g. Asia/Singapore (defaults to this ${MAC} timezone)`),
    };
    const toSchedule = (a: {
      kind: RoutineSchedule['kind'];
      hour?: number;
      minute?: number;
      days_of_week?: number[];
      day_of_month?: number;
      every_minutes?: number;
      timezone?: string;
    }): RoutineSchedule => ({
      kind: a.kind,
      ...(a.hour !== undefined ? { hour: a.hour } : {}),
      ...(a.minute !== undefined ? { minute: a.minute } : {}),
      ...(a.days_of_week ? { daysOfWeek: a.days_of_week } : {}),
      ...(a.day_of_month !== undefined ? { dayOfMonth: a.day_of_month } : {}),
      ...(a.every_minutes !== undefined ? { everyMinutes: a.every_minutes } : {}),
      ...(a.timezone ? { timezone: a.timezone } : {}),
    });
    const triggerShape = z
      .object({
        kind: z
          .enum(['schedule', 'folder', 'page', 'email', 'calendar'])
          .describe('folder: a new file lands in a folder. page: a web page changes, or a number on it crosses a line. email: a new email in Apple Mail matches. calendar: an event starts soon. schedule: back to the schedule.'),
        path: z.string().optional().describe(`folder: the folder, e.g. ~/Downloads. One of this crew's folders, or one the owner named to you. Only files landing at its top level count. macOS may ask the owner once to let Surfers see it.`),
        match: z.string().optional().describe('folder: only files whose name contains this or fits it, e.g. "statement" or "*.pdf". calendar: only events whose title contains this.'),
        url: z.string().optional().describe('page: the web address to watch'),
        find: z.string().optional().describe('page: text next to the part to watch, e.g. "Price" or "In stock", or a /regex/ whose first group is the number. Leave out to watch the whole page (or its first price, with below/above).'),
        below: z.number().optional().describe('page: start when the number drops below this'),
        above: z.number().optional().describe('page: start when the number rises above this'),
        every_minutes: z.number().int().optional().describe('page: check every N minutes (15 to 1440, default 30). email: every N minutes (5 to 1440, default 5).'),
        from: z.string().optional().describe('email: words in the sender, e.g. "dbs.com" or "Jane"'),
        subject: z.string().optional().describe('email: words in the subject'),
        contains: z.string().optional().describe('email: words in the subject, sender or text'),
        minutes_before: z.number().int().optional().describe('calendar: start this many minutes before an event (1 to 1440, default 15)'),
        calendar: z.string().optional().describe('calendar: only events on the calendar with this name'),
      })
      .describe(
        `What starts the routine instead of a clock. Email reads the accounts set up in Apple Mail on this ${MAC} (no sign-in; only while Mail is open); calendar reads Apple Calendar. Each happening starts one run (at most 20 a day); a run waits while the last one is still open.`,
      );
    type TriggerArgs = z.infer<typeof triggerShape>;
    const toTrigger = (a?: TriggerArgs): RoutineTrigger | undefined => {
      if (!a) return undefined;
      if (a.kind === 'schedule') return { kind: 'schedule' };
      if (a.kind === 'folder') {
        if (!a.path?.trim()) throw new Error('Say which folder to watch (path).');
        const abs = expandFolder(a.path);
        if (!this.ownerNamedFolder(p, abs)) {
          throw new Error(`${abs} isn't one of this crew's folders and the owner hasn't named it in this chat. Ask the owner which folder to watch, then try again.`);
        }
        return { kind: 'folder', path: abs, ...(a.match ? { match: a.match } : {}) };
      }
      if (a.kind === 'page') {
        return { kind: 'page', url: a.url || '', ...(a.find ? { find: a.find } : {}), ...(a.below !== undefined ? { below: a.below } : {}), ...(a.above !== undefined ? { above: a.above } : {}), ...(a.every_minutes !== undefined ? { everyMinutes: a.every_minutes } : {}) };
      }
      if (a.kind === 'email') {
        return { kind: 'email', ...(a.from ? { from: a.from } : {}), ...(a.subject ? { subject: a.subject } : {}), ...(a.contains ? { contains: a.contains } : {}), ...(a.every_minutes !== undefined ? { everyMinutes: a.every_minutes } : {}) };
      }
      return { kind: 'calendar', minutesBefore: a.minutes_before ?? 15, ...(a.calendar ? { calendar: a.calendar } : {}), ...(a.match ? { match: a.match } : {}) };
    };
    const watchNote = (t: RoutineLifeTrigger): string =>
      t.kind === 'folder'
        ? 'Watching now; files already there don\'t count.'
        : t.kind === 'page'
          ? `First check now, then every ${t.everyMinutes || 30} minutes.`
          : t.kind === 'email'
            ? 'Emails already in the inbox don\'t count. Mail must be open on this ' + MAC + '; macOS may ask the owner once to let Surfers read Mail.'
            : 'macOS may ask the owner once to let Surfers read Calendar.';
    const statusOf = (r: Routine): string => {
      if (!r.enabled) return `Paused${r.pausedReason ? ` (${r.pausedReason})` : ''}`;
      if (r.trigger && r.trigger.kind !== 'schedule') {
        const err = this.life.stateOf(r.id)?.lastError;
        return err ? `Listening (last check failed: ${err})` : 'Listening';
      }
      return `Active (next: ${formatNextRun(r.nextRunAt)})`;
    };

    return [
      {
        name: 'create_routine',
        description:
          'Create a routine for this bot or project. It runs on a schedule (every weekday at 9am, every Monday at 10am, every 4 hours), or starts when something happens (give trigger instead of schedule): a new file lands in a folder ("when a bank statement lands in Downloads, file it"), a web page changes or a price on it crosses a line ("tell me when this drops below 300"), an email matching a search arrives in Apple Mail ("when an email from my bank arrives…"), or a calendar event is about to start. Each run starts an isolated task with its own clean context; for a trigger, what happened (the file path, old → new value, the email) comes first in its brief. Set it up yourself from what the owner said; do not send them to Settings. Shows a quiet Routine status line in the chat.',
        shape: {
          name: z.string().describe('Short plain title, e.g. "Daily Staff iOS job search"'),
          prompt: z.string().describe('Clear instructions for what each run should do'),
          schedule: z.object(scheduleShape).optional().describe('When it runs on a clock. Leave out when it starts on a trigger.'),
          trigger: triggerShape.optional(),
          notify: z.enum(['changes', 'always', 'needs_only']).optional().describe('changes (default: quiet when nothing new), always (briefings), or needs_only'),
          missed_policy: z.enum(['catch_up', 'skip']).optional().describe('catch_up (run once on wake within 12h) or skip (default for intervals)'),
          read_only: z.boolean().optional().describe('True to lock runs of this routine to safe/read-only commands'),
        },
        run: async (a) => {
          const trigger = toTrigger(a.trigger);
          if (!a.schedule && !trigger) return 'Give a schedule, or a trigger saying what starts it.';
          const r = this.routines.create({
            projectId: p.id,
            name: a.name,
            prompt: a.prompt,
            ...(a.schedule ? { schedule: toSchedule(a.schedule) } : {}),
            ...(trigger ? { trigger } : {}),
            notify: a.notify as RoutineNotifyMode | undefined,
            missedPolicy: a.missed_policy as RoutineMissedPolicy | undefined,
            readOnly: a.read_only,
          });
          this.addMessage({ projectId: p.id, role: 'routine', text: `${r.name} · ${formatTrigger(r)}`, routine: { routineId: r.id, action: 'created' } });
          return `Created routine "${r.name}" (${r.id}): ${formatTrigger(r)}.${isLifeTrigger(r.trigger) ? ` ${watchNote(r.trigger)}` : r.nextRunAt ? ` Next run: ${formatNextRun(r.nextRunAt)}.` : ''}`;
        },
      },
      {
        name: 'list_routines',
        description: 'List all routines belonging to this bot or project, with their schedule or trigger, status, and next run.',
        shape: {},
        run: async () => {
          const list = this.routines.list(p.id);
          if (!list.length) return 'No routines set up yet.';
          return list
            .map((r) => `${r.id} · ${r.name} · ${formatTrigger(r)} · ${statusOf(r)}`)
            .join('\n');
        },
      },
      {
        name: 'update_routine',
        description: 'Update an existing routine: rename it, change its prompt, schedule or trigger (trigger kind "schedule" goes back to the schedule), pause or resume it, or adjust notifications.',
        shape: {
          routine_id: z.string().describe('The routine id from list_routines'),
          name: z.string().optional(),
          prompt: z.string().optional(),
          schedule: z.object(scheduleShape).optional(),
          trigger: triggerShape.optional(),
          enabled: z.boolean().optional().describe('false to pause, true to resume'),
          notify: z.enum(['changes', 'always', 'needs_only']).optional(),
          missed_policy: z.enum(['catch_up', 'skip']).optional(),
          read_only: z.boolean().optional(),
        },
        run: async (a) => {
          const existing = this.routines.get(a.routine_id);
          if (existing.projectId !== p.id) throw new Error('That routine belongs to another project');
          const wasEnabled = existing.enabled;
          const trigger = toTrigger(a.trigger);
          const r = this.routines.update(a.routine_id, {
            ...(a.name !== undefined ? { name: a.name } : {}),
            ...(a.prompt !== undefined ? { prompt: a.prompt } : {}),
            ...(a.schedule ? { schedule: toSchedule(a.schedule) } : {}),
            ...(trigger ? { trigger } : {}),
            ...(a.enabled !== undefined ? { enabled: a.enabled } : {}),
            ...(a.notify ? { notify: a.notify as RoutineNotifyMode } : {}),
            ...(a.missed_policy ? { missedPolicy: a.missed_policy as RoutineMissedPolicy } : {}),
            ...(a.read_only !== undefined ? { readOnly: a.read_only } : {}),
          });
          const action = a.enabled === false && wasEnabled ? 'paused' : a.enabled === true && !wasEnabled ? 'resumed' : 'updated';
          this.addMessage({ projectId: p.id, role: 'routine', text: `${r.name} · ${formatTrigger(r)}`, routine: { routineId: r.id, action } });
          return `Updated routine "${r.name}" (${r.id}): ${formatTrigger(r)} · ${statusOf(r)}.`;
        },
      },
      {
        name: 'delete_routine',
        description: 'Delete a routine permanently when the owner asks to remove it.',
        shape: { routine_id: z.string().describe('The routine id from list_routines') },
        run: async (a) => {
          const existing = this.routines.get(a.routine_id);
          if (existing.projectId !== p.id) throw new Error('That routine belongs to another project');
          this.routines.remove(a.routine_id);
          return `Deleted routine "${existing.name}".`;
        },
      },
    ];
  }

  // ---------- crew talk ----------
  //
  // Any bot can ask any other bot of the owner a question (ask_crew), from its chat or a task. The asked bot answers
  // in one quick, read-only turn from its memory, files, live data and recent chat; it never starts work. The talk
  // shows as a card in the asking chat and as a quiet line in the asked bot's chat.

  private askCrewTool(p: Project, where: { taskId?: string }): ToolSpec {
    return {
      name: 'ask_crew',
      description:
        "Ask another bot in the owner's crew a question and get its answer back right away (it takes a few seconds). They answer from their memory, files, live data and chat with the owner; they don't do work for you. Use it when the owner tags them, or when what you need probably lives with them.",
      shape: {
        bot: z.string().describe('Their name, as listed under "Your crew"'),
        question: z.string().describe("One clear question with what they need to understand it, like \"What is the owner's current role, years of experience and highest qualification? Is there a resume file?\""),
      },
      run: async (a: { bot: string; question: string }) => this.askCrew(p, where, a.bot, a.question),
    };
  }

  /** One crew asks another: both chats get the talk, the asked bot answers in one turn, the answer goes back as the tool's result. */
  /** The crew member a bot named (exactly, or by the start of its name), or why there is none. */
  private crewNamed(asker: Project, name: string): Project | string {
    const norm = (x: string) => x.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    const want = norm(String(name || '').replace(/^@/, ''));
    const others = this.data.projects.filter((b) => b.id !== asker.id);
    const target = want ? this.data.projects.find((b) => norm(b.name) === want) || others.find((b) => norm(b.name).startsWith(want)) : undefined;
    return target || `No bot called "${name}" in the crew. The crew: ${others.map((b) => b.name).join(', ') || 'nobody else yet'}.`;
  }

  private async askCrew(asker: Project, where: { taskId?: string }, name: string, question: string): Promise<string> {
    const target = this.crewNamed(asker, name);
    if (typeof target === 'string') return target;
    if (target.id === asker.id) return 'That is you. Answer it yourself.';
    const ask = String(question || '').trim();
    if (!ask) return 'Say what you want to know.';
    const since = Date.now() - CREW_ASK_WINDOW;
    const asked = this.data.messages.filter((m) => m.talk?.side === 'asker' && m.projectId === asker.id && (m.taskId || undefined) === where.taskId && m.at > since).length;
    if (asked >= CREW_ASK_LIMIT) return `You asked the crew ${asked} times here in the last half hour. Work with what you have, or ask the owner.`;
    const talk = { id: newId('talk'), fromId: asker.id, fromName: asker.name, toId: target.id, toName: target.name, ask, state: 'asking' as const };
    const mine = this.addMessage({ projectId: asker.id, ...(where.taskId ? { taskId: where.taskId } : {}), role: 'talk', text: `Asked ${target.name}: ${ask}`, talk: { ...talk, side: 'asker' } });
    const theirs = this.addMessage({ projectId: target.id, role: 'talk', text: `${asker.name} asked: ${ask}`, talk: { ...talk, side: 'asked' } });
    let answer = '';
    let why = '';
    try {
      answer = await this.crewAnswer(target, asker, ask);
    } catch (e) {
      why = (e as Error).message;
    }
    const done = answer ? { state: 'answered' as const, answer, doneAt: Date.now() } : { state: 'failed' as const, doneAt: Date.now() };
    for (const m of [mine, theirs]) if (m.talk) m.talk = { ...m.talk, ...done };
    this.store.changed();
    if (!answer) return `${target.name} couldn't answer${why ? ' (' + why + ')' : ''}. Carry on without it, or ask the owner.`;
    return `${target.name} says:\n${answer}`;
  }

  /** The asked bot's one quick turn: fresh session, read-only, on its own AI and model at low effort. */
  private async crewAnswer(p: Project, from: Project, ask: string): Promise<string> {
    const agent: AgentId = p.agent || 'claude';
    if (this.agents && !(await this.agents.ready(agent))) throw new Error(`${AGENTS[agent].label} is not connected`);
    const effort = this.chooseModel(agent, p.model, 'low').effort;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.crewAnswerMs);
    const parts: string[] = [];
    try {
      const res = await this.runEngine({ projectId: p.id }, {
        role: 'lead',
        agent,
        agentKey: await this.agents?.key(agent),
        prompt: `[question from ${from.name}] ${ask}`,
        attachments: [],
        cwd: this.leadHome(p),
        extraDirs: [...p.folders.slice(1).map((f) => f.path), ...this.uploadsDir(p.id)],
        model: p.model,
        effort,
        system: crewAnswerSystem(p, from, this.memory.prompt(p.id), this.chatLines(p.id)) + this.skills.prompt(p.id) + this.dataStores.promptLines(p.id),
        tools: this.dataStores.tools(p, () => undefined).filter((x) => x.name === 'data_read'),
        disallowedTools: [],
        mcpServers: {},
        apiKey: await this.secrets.get('claude'),
        canUseTool: async (name, input) => {
          const priv = toolHit(name, input || {}, this.leadPrivacyScope(p));
          if (priv) return { allow: false, message: privacyRefusal(priv) };
          if (CREW_READ_TOOLS.includes(name)) return { allow: true };
          return { allow: false, message: 'You only answer here: read your files and data, nothing else.' };
        },
        onText: (x) => void parts.push(x),
        onStep: () => undefined,
        onTokens: (_sessionId, total) => {
          p.leadTokens = addUse(p.leadTokens, total);
          this.usageLog.add(Date.now(), agent, p.id, undefined, total);
          this.store.changed();
        },
        signal: abort.signal,
      });
      if (res.error && !parts.length) throw new Error(abort.signal.aborted ? 'it took too long' : res.error);
    } finally {
      clearTimeout(timer);
    }
    return parts.join('\n\n').trim();
  }

  /** A bot's recent chat with the owner, oldest first, for its crew answers. */
  private chatLines(projectId: string): string {
    const msgs = this.data.messages.filter((m) => m.projectId === projectId && !m.taskId && (m.role === 'user' || m.role === 'assistant') && !m.progress && m.text?.trim());
    const lines: string[] = [];
    let size = 0;
    for (let i = msgs.length - 1; i >= 0 && lines.length < 20; i--) {
      const line = (msgs[i].role === 'user' ? 'Owner: ' : 'You: ') + msgs[i].text.trim().replace(/\s+/g, ' ').slice(0, 600);
      if (size + line.length > 8000) break;
      lines.unshift(line);
      size += line.length;
    }
    return lines.join('\n');
  }

  // ---------- crew hand-offs ----------
  //
  // A bot hands real work to another bot (hand_to_crew), from its chat or a task. Unless your latest message asked
  // for it, you OK it first: a card in a bot chat, a question in a task. Then the other bot's lead gets a turn with the
  // request (waiting, like a task's hand_to_lead, while its AI can't take one), works in its own chat, and its reply
  // or its tasks' summaries go back to the bot that asked, which carries on. One talk card in each chat shows how it goes.

  private handToCrewTool(p: Project, where: { taskId?: string }): ToolSpec {
    return {
      name: 'hand_to_crew',
      description:
        "Hand real work to another bot in the owner's crew when it is their job, not yours (like jobs you found, for the bot that applies to them). Not for questions: use ask_crew for those. They work on it in their own chat, and their result comes back to you here as a message from the app when it is done. The owner OKs it first, unless their latest message asked for exactly this. Don't hand back work that was handed to you.",
      shape: {
        bot: z.string().describe('Their name, as listed under "Your crew"'),
        request: z.string().describe("The work, with everything they need: they can't see this chat. Like \"Apply to these 3 jobs with the owner's resume (in your files): 1. iOS Engineer at Acme, https://… 2. …\""),
      },
      run: async (a: { bot: string; request: string }) => this.handToCrew(p, where, a.bot, a.request),
    };
  }

  /** hand_to_crew: checks, the owner's OK (or their message that already asked for it), then the work goes. */
  private async handToCrew(asker: Project, where: { taskId?: string }, name: string, request: string): Promise<string> {
    const target = this.crewNamed(asker, name);
    if (typeof target === 'string') return target;
    if (target.id === asker.id) return 'That is you. Do it yourself.';
    const ask = String(request || '').trim();
    if (!ask) return 'Say what you want them to do.';
    // Work handed to this bot (or to the task it started for it): handing it on to anyone it came through goes round in a circle.
    const parent = this.handParent(asker, where);
    const chain = [...(parent?.chain || []), asker.id];
    if (chain.includes(target.id))
      return `Not handed: this work came to you from ${parent?.fromName || target.name}, and handing it to ${target.name} goes round in a circle. Do it yourself, or say in one line what is missing; your reply goes back by itself.`;
    const here = (m: Message) => m.projectId === asker.id && (m.taskId || undefined) === where.taskId && m.talk?.kind === 'hand' && m.talk.side === 'asker';
    const mine = this.data.messages.filter(here);
    const open = mine.find((m) => m.talk!.state === 'waiting' && m.talk!.toId === target.id);
    const okd = !parent && this.ownerAskedHand(asker, where, target, open);
    if (open) {
      if (!okd) return `The card asking the owner's OK to hand this to ${target.name} is already waiting. End your turn; you hear back here.`;
      // They said yes in words: the waiting card goes, with the newer request.
      open.talk = { ...open.talk!, ask };
      return this.decideHand(open, true);
    }
    const since = Date.now() - CREW_ASK_WINDOW;
    const recent = mine.filter((m) => m.at > since).length;
    if (recent >= CREW_HAND_LIMIT) return `You handed work to the crew ${recent} times here in the last half hour. Do it yourself, or ask the owner.`;
    const talk: CrewTalk = { id: newId('talk'), kind: 'hand', side: 'asker', fromId: asker.id, fromName: asker.name, toId: target.id, toName: target.name, ask, state: 'waiting', chain };
    const card = this.addMessage({ projectId: asker.id, ...(where.taskId ? { taskId: where.taskId } : {}), role: 'talk', text: `Handed to ${target.name}: ${ask}`, talk });
    if (okd) return this.decideHand(card, true);
    if (where.taskId) {
      // In a task: the usual question card, and the call waits for the answer.
      const t = this.store.task(where.taskId);
      const answer = await this.ask(t, { kind: 'question', text: `Hand this to ${target.name}? ${clip(ask.replace(/\s+/g, ' '), 300)}`, options: [SEND_IT, NOT_NOW], talkId: talk.id });
      if (answer === NO_ANSWER) return `The owner hasn't answered yet. End your turn; what they say about handing it to ${target.name} comes back to you.`;
      return card.talk?.state === 'waiting' ? this.decideHand(card, saysYes(answer)) : this.handWords(card);
    }
    this.touch(asker, `Wants to hand work to ${target.name}`);
    this.store.changed();
    return `The owner sees a card asking their OK to hand this to ${target.name}. End your turn with one short line saying so. You hear back here when ${target.name} is done, or if the owner says not now.`;
  }

  /** The talk of work handed to this bot that this lead turn (or this task, started for it) works on. */
  private handParent(asker: Project, where: { taskId?: string }): CrewTalk | undefined {
    const turn = where.taskId ? undefined : this.crewHands.get(asker.id);
    for (const m of this.data.messages) {
      const k = m.talk;
      if (k?.kind !== 'hand' || k.side !== 'asked' || m.projectId !== asker.id) continue;
      if (turn ? k.id === turn.talkId : !!where.taskId && !!k.taskIds?.includes(where.taskId)) return k;
    }
    return undefined;
  }

  /**
   * The owner already asked for this: their latest message in this chat names the other bot (one hand-off per
   * message), or says yes after the card that waits for their OK.
   */
  private ownerAskedHand(asker: Project, where: { taskId?: string }, target: Project, open?: Message): boolean {
    let last: Message | undefined;
    for (let i = this.data.messages.length - 1; i >= 0 && !last; i--) {
      const m = this.data.messages[i];
      // In a task, a lead's message_task is signed "From <name>: ", never the owner's.
      if (m.projectId === asker.id && (m.taskId || undefined) === where.taskId && !m.threadId && m.role === 'user' && !/^From [^:]{1,80}: /.test(m.text)) last = m;
    }
    if (!last) return false;
    if (open) return last.at >= open.at && saysYes(last.text);
    const esc = target.name.replace(/[-_\s]+/g, ' ').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[-_\\s]+');
    if (!new RegExp(`(^|[^\\p{L}\\p{N}])@?${esc}($|[^\\p{L}\\p{N}])`, 'iu').test(last.text)) return false;
    return !this.data.messages.some((m) => m.talk?.kind === 'hand' && m.talk.side === 'asker' && m.talk.toId === target.id && m.projectId === asker.id && (m.taskId || undefined) === where.taskId && m.at >= last!.at);
  }

  /** The card in the asking chat for a hand-off. */
  private handCard(talkId: string): Message | undefined {
    return this.data.messages.find((m) => m.talk?.id === talkId && m.talk.side === 'asker');
  }

  /** Both cards of one hand-off change together. */
  private setHand(talkId: string, patch: Partial<CrewTalk>) {
    for (const m of this.data.messages) if (m.talk?.id === talkId) m.talk = { ...m.talk, ...patch };
    this.store.changed();
  }

  /** What the asking bot hears about a hand-off that was already decided. */
  private handWords(card: Message): string {
    const k = card.talk!;
    return k.state === 'declined' ? `The owner said not now to handing it to ${k.toName}. Carry on without it.` : `Handed to ${k.toName}. Their result comes back to you here when it is done.`;
  }

  /**
   * Send it / Not now on a hand-off card, from a bot chat (Mac or phone). In a task, the card's question is answered
   * the usual way, so the call that waits on it hears.
   */
  answerHand(messageId: string, send: boolean): Message {
    const card = this.data.messages.find((m) => m.id === messageId && m.talk?.kind === 'hand' && m.talk.side === 'asker');
    if (!card?.talk) throw new HttpError(404, 'No such card');
    if (card.talk.state !== 'waiting') throw new HttpError(409, 'Already answered');
    const t = card.taskId ? this.data.tasks.find((x) => x.id === card.taskId) : undefined;
    if (t?.question?.talkId === card.talk.id) this.answer(t.id, t.question.id, send ? SEND_IT : NOT_NOW);
    else this.decideHand(card, send);
    return card;
  }

  /** The owner's answer on a hand-off: it goes to the other bot, or not. Returns what the asking bot is told. */
  private decideHand(card: Message, send: boolean): string {
    const k = card.talk!;
    if (k.state !== 'waiting') return this.handWords(card);
    const asker = this.data.projects.find((p) => p.id === card.projectId);
    if (!send) {
      this.setHand(k.id, { state: 'declined', doneAt: Date.now() });
      // A bot chat's turn ended when it asked: it hears with its next one.
      if (asker && !card.taskId) asker.pending.push(`The owner said not now to handing "${clip(k.ask, 80)}" to ${k.toName}.`);
      return this.handWords(card);
    }
    const target = this.data.projects.find((p) => p.id === k.toId);
    if (!target) {
      this.setHand(k.id, { state: 'failed', doneAt: Date.now() });
      return `${k.toName} is no longer in the crew. Do it yourself, or tell the owner.`;
    }
    this.setHand(k.id, { state: 'sent' });
    // Quiet in their chat, like a question from the crew: it never counts as unread.
    const theirs = this.addMessage({ projectId: target.id, role: 'talk', text: `${k.fromName} handed over: ${k.ask}`, talk: { ...card.talk!, side: 'asked' } });
    const held: HeldHandoff = { taskId: card.taskId || '', title: k.fromName, text: crewHandMessage({ name: k.fromName }, k.ask), messageId: theirs.id, at: Date.now(), talkId: k.id };
    this.queue('lead:' + target.id, async () => {
      if (!this.data.projects.includes(target)) return this.finishHand(k.id, undefined, `${k.toName} was removed`);
      // Its AI can't take turns now (out of usage, signed out): the work waits with the usual card, and goes by itself when it can.
      const b = await this.leadCant(target);
      if (b) return this.holdHandoff(target, held, b);
      if (target.heldHandoffs?.length) {
        target.heldHandoffs.push(held);
        return this.release(target);
      }
      await this.leadTurn(target, held.text, [], undefined, [], held);
    });
    this.store.changed();
    const agent: AgentId = target.agent || 'claude';
    const until = this.usage?.limited(agent);
    const wall = until ? ` (${AGENTS[agent].label}, the AI ${k.toName} runs on, is out of usage until ${resetLabel(until)}, so it starts then)` : '';
    return `Handed to ${k.toName}${wall}. Tell the owner in one line, then carry on with your own work, or end your turn if you have none. Their result comes back to you here when it is done; don't wait for it or hand it again.`;
  }

  /**
   * The lead's turn on handed work started a task for it, or sent it to one: noted on the talk right away, so that
   * task can't hand it back round in a circle, and its summary is the result.
   */
  private handTask(p: Project, t: Task) {
    const ch = this.crewHands.get(p.id);
    if (!ch || ch.started.includes(t)) return;
    ch.started.push(t);
    this.setHand(ch.talkId, { taskIds: [...new Set([...(this.handCard(ch.talkId)?.talk?.taskIds || []), t.id])] });
  }

  /** The other bot's turn on handed work ended: its tasks carry on with it, or what it said is the result. */
  private handTurnDone(hand: CrewHandTurn, why?: string) {
    const card = this.handCard(hand.talkId);
    if (!card?.talk || !['sent', 'working'].includes(card.talk.state)) return;
    if (hand.started.length) {
      // A task it sent the work to may be finished already.
      for (const t of hand.started) if (t.status === 'ready' || t.status === 'done') this.handProgress(t);
      return;
    }
    const said = hand.replies.filter((m) => !m.progress && m.text.trim()).map((m) => m.text.trim()).join('\n\n');
    if (said) this.finishHand(hand.talkId, said);
    else this.finishHand(hand.talkId, undefined, why || 'it said nothing');
  }

  /** A task finished: work handed over that it carried is done once all of its tasks are. */
  private handProgress(t: Task) {
    for (const m of this.data.messages) {
      const k = m.talk;
      if (k?.kind !== 'hand' || k.side !== 'asker' || k.state !== 'working' || !k.taskIds?.includes(t.id)) continue;
      const tasks = k.taskIds.map((id) => this.data.tasks.find((x) => x.id === id)).filter((x): x is Task => !!x);
      if (tasks.some((x) => x.status !== 'ready' && x.status !== 'done')) continue;
      this.finishHand(k.id, tasks.map((x) => (tasks.length > 1 ? `${x.title}: ` : '') + (x.summary || x.line || 'Finished')).join('\n'));
    }
  }

  /** Handed work is over: both cards say how, and the bot that handed it hears the result and carries on. */
  private finishHand(talkId: string, result?: string, why?: string) {
    const card = this.handCard(talkId);
    const k = card?.talk;
    if (!card || !k || ['done', 'failed', 'declined'].includes(k.state)) return;
    const what = `the work you handed over ("${clip(k.ask.replace(/\s+/g, ' '), 100)}")`;
    if (result !== undefined) this.setHand(talkId, { state: 'done', answer: result.slice(0, 4000), doneAt: Date.now() });
    else this.setHand(talkId, { state: 'failed', doneAt: Date.now() });
    const notice = result !== undefined ? `${k.toName} finished ${what}. Their result:\n${result.slice(0, 4000)}` : `${k.toName} couldn't finish ${what}${why ? ': ' + why : ''}.`;
    const asker = this.data.projects.find((p) => p.id === card.projectId);
    if (!asker) return;
    if (card.taskId) {
      const t = this.data.tasks.find((x) => x.id === card.taskId);
      if (t) this.tellTask(t, notice);
      return;
    }
    // A bot chat gets a turn of its own, unless its AI can't take one now: then it hears with its next.
    this.queueLead(asker, async () => {
      if (!this.data.projects.includes(asker)) return;
      if (await this.leadCant(asker)) return void asker.pending.push(notice);
      await this.leadTurn(asker, `[from the app] ${notice}\nCarry on with it, and tell the owner what came back in a few words.`);
    });
  }

  /** A [from the app] notice for a task, with a turn to read it: after the turn under way, or a new one (reopening it if it finished). */
  private tellTask(t: Task, notice: string) {
    (t.notices ||= []).push(notice);
    this.store.changed();
    const prompt = 'What you handed to the crew came back (above). Carry on with it.';
    const wake = () => {
      if (this.data.tasks.includes(t) && t.notices?.includes(notice) && !this.running(t)) this.resumeTask(t, prompt, [], []);
    };
    if (this.running(t)) void (this.chains.get('task:' + t.id) || Promise.resolve()).then(wake);
    else wake();
  }

  // ---------- groups ----------
  //
  // A group is a chat with several bots. Every message you post starts a thread. When you @mention bots, they get it
  // straight away; otherwise the group's coordinator (a light model, never shown as a bot) plans steps with one owner
  // each. A bot's part runs as one of its own tasks, with its folders, apps and memory, and its replies show in the
  // thread. Bots hand off with ask_bot; a step budget per thread keeps them from going round in circles.

  private get groupList(): Group[] {
    return (this.data.groups ||= []);
  }

  private get threadList(): Thread[] {
    return (this.data.threads ||= []);
  }

  private group(id: string): Group {
    const g = this.groupList.find((x) => x.id === id);
    if (!g) throw new HttpError(404, 'No such group');
    return g;
  }

  /** True when this id is a group's (its chat takes files the way a bot's does). */
  hasGroup(id: string): boolean {
    return this.groupList.some((x) => x.id === id);
  }

  private thread(id: string): Thread {
    const th = this.threadList.find((x) => x.id === id);
    if (!th) throw new HttpError(404, 'No such thread');
    return th;
  }

  private cleanMembers(raw: unknown): string[] {
    if (!Array.isArray(raw)) throw new HttpError(400, 'members is a list of bot ids');
    const ids = [...new Set(raw.map(String))];
    for (const id of ids) if (!this.data.projects.some((p) => p.id === id)) throw new HttpError(400, 'Unknown bot');
    if (!ids.length) throw new HttpError(400, 'Pick at least one bot');
    return ids;
  }

  createGroup(input: { name?: string; about?: string; members?: unknown }): Group {
    const name = String(input.name || '').trim();
    if (!name) throw new HttpError(400, 'Give the group a name');
    const g: Group = {
      id: newId('g'),
      name: name.slice(0, 80),
      ...(String(input.about || '').trim() ? { about: String(input.about).trim().slice(0, 500) } : {}),
      members: this.cleanMembers(input.members),
      createdAt: Date.now(),
      lastActivity: Date.now(),
      lastLine: 'No threads yet',
      seenAt: Date.now(),
    };
    this.groupList.unshift(g);
    this.store.changed();
    return g;
  }

  updateGroup(id: string, patch: { name?: string; about?: string; members?: unknown; pinned?: boolean }): Group {
    const g = this.group(id);
    if (patch.pinned !== undefined) {
      if (!patch.pinned) delete g.pinnedAt;
      else if (!g.pinnedAt) g.pinnedAt = Date.now();
    }
    if (patch.name !== undefined) {
      if (!String(patch.name).trim()) throw new HttpError(400, 'Give the group a name');
      g.name = String(patch.name).trim().slice(0, 80);
    }
    if (patch.about !== undefined) {
      const a = String(patch.about || '').trim();
      if (a) g.about = a.slice(0, 500);
      else delete g.about;
    }
    if (patch.members !== undefined) g.members = this.cleanMembers(patch.members);
    this.store.changed();
    return g;
  }

  /**
   * Deletes the group and its threads. Crew members stay independent unless explicitly listed in `deleteCrew`.
   * When `keepHidden` is true, former unassigned crew (only in this group, no direct chat) stay tucked away from the sidebar
   * while remaining reachable in + New, Add crew, and ⌘K.
   */
  async deleteGroup(id: string, opts?: { deleteCrew?: string[]; keepHidden?: boolean }): Promise<void> {
    const g = this.group(id);
    const formerMembers = [...g.members];
    const otherGroups = this.groupList.filter((x) => x.id !== g.id);
    const unassignedIds = new Set<string>();
    for (const pid of formerMembers) {
      const p = this.data.projects.find((x) => x.id === pid);
      if (!p) continue;
      const inOther = otherGroups.some((o) => o.members.includes(pid));
      if (!inOther && !hasDirectChat(p, this.data.messages, this.data.tasks)) unassignedIds.add(pid);
    }
    const toDelete = new Set((opts?.deleteCrew || []).filter((pid) => formerMembers.includes(pid)));

    for (const th of this.threadList.filter((x) => x.groupId === g.id)) {
      this.halt('coord:' + th.id, 'deleted');
      for (const t of this.data.tasks.filter((x) => x.threadId === th.id)) {
        delete t.threadId;
        delete t.planItemId;
      }
    }
    this.data.threads = this.threadList.filter((x) => x.groupId !== g.id);
    this.data.groups = this.groupList.filter((x) => x.id !== g.id);
    this.data.messages = this.data.messages.filter((m) => m.groupId !== g.id);
    // The group's Apps go with it: their pages stay as plain artifacts in the chats that made them, without data.
    for (const m of this.data.messages) if (m.artifact?.groupId === g.id) m.artifact = { ...m.artifact, app: undefined, groupId: undefined };
    this.dataStores.dropProject(g.id);
    this.removeDir(path.join(this.store.dir, 'groups', g.id));
    this.files.remove(g.id);

    for (const pid of toDelete) {
      if (this.data.projects.some((x) => x.id === pid)) await this.deleteProject(pid);
    }
    if (opts?.keepHidden) {
      for (const pid of unassignedIds) {
        if (toDelete.has(pid)) continue;
        const p = this.data.projects.find((x) => x.id === pid);
        if (p) p.hiddenFromSidebar = true;
      }
    }
    this.store.changed();
  }

  seenGroup(id: string): void {
    this.group(id).seenAt = Date.now();
    delete this.group(id).unread;
    this.store.changed();
  }

  seenThread(id: string): void {
    const th = this.thread(id);
    th.seenAt = Date.now();
    this.group(th.groupId).seenAt = Date.now();
    this.store.changed();
  }

  /** You posted in a group: a new thread, sent to the bots you @mentioned, or to the coordinator to plan. */
  postInGroup(groupId: string, text: string, attachments?: unknown, models?: unknown): Thread {
    const g = this.group(groupId);
    const files = this.files.resolve(g.id, attachments);
    const words = String(text || '').trim() || (files.length ? filesLine(files) : '');
    if (!words) throw new HttpError(400, 'Type a message first');
    if (!membersOf(g, this.data.projects).length) throw new HttpError(400, 'Add a bot to this group first');
    const th: Thread = { id: newId('th'), groupId: g.id, title: threadTitle(words, membersOf(g, this.data.projects).map((b) => b.name)), createdAt: Date.now(), lastActivity: Date.now(), lastLine: replyLine(words), seenAt: Date.now(), steps: 0, stepLimit: STEP_LIMIT };
    this.threadList.push(th);
    this.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'user', text: words, ...attachedTo(files) });
    this.touchThread(g, th, 'You: ' + words);
    void this.routeOwner(g, th, words + filesNote(files), true, models);
    return th;
  }

  /** You wrote in a thread: to the bots you @mentioned, straight to the one bot working on it, or to the coordinator. */
  postInThread(threadId: string, text: string, attachments?: unknown, models?: unknown): Message {
    const th = this.thread(threadId);
    const g = this.group(th.groupId);
    const files = this.files.resolve(g.id, attachments);
    const words = String(text || '').trim() || (files.length ? filesLine(files) : '');
    if (!words) throw new HttpError(400, 'Type a message first');
    const msg = this.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'user', text: words, ...attachedTo(files) });
    th.stopped = false;
    th.seenAt = Date.now();
    this.touchThread(g, th, 'You: ' + words);
    void this.routeOwner(g, th, words + filesNote(files), false, models);
    return msg;
  }

  private routeOwner(g: Group, th: Thread, text: string, first: boolean, models?: unknown): Promise<void> {
    return this.loosely(this.routeOwnerInner(g, th, text, first, models));
  }

  private async routeOwnerInner(g: Group, th: Thread, text: string, first: boolean, models?: unknown) {
    const members = membersOf(g, this.data.projects);
    // The model you picked for each bot, by words ("@Dev on Opus") or by a tap on its tag; words win.
    const words = modelWords(text.replace(FILES_NOTE_RE, ''), members, await this.modelSources());
    const taps = cleanPicks(models);
    if (Object.keys(words.picks).length || words.all || Object.keys(taps).length) this.ownerPicks.set(th.id, { words, taps });
    else this.ownerPicks.delete(th.id);
    const named = mentionsIn(text, members);
    if (named.length) {
      // @all wakes every bot, each told it went to everyone so the ones with nothing to add stay brief.
      const note = mentionsAll(text, members) ? ALL_NOTE : undefined;
      for (const id of named) void this.wakeBot(g, th, id, text, undefined, undefined, undefined, note);
      return;
    }
    // One bot in the group: no need for the router. Otherwise it picks who answers, even when one bot is already on the
    // thread: "Say hi to everyone" in a thread Dev started still goes to the whole crew.
    if (members.length === 1) return void this.wakeBot(g, th, members[0].id, text);
    const on = threadTasks(th, this.data.tasks).filter((t) => members.some((b) => b.id === t.projectId));
    const crew = [...new Map(on.map((t) => [t.projectId, t])).values()].map((t) => `${this.data.projects.find((p) => p.id === t.projectId)?.name} (${STATUS_LABEL[t.status]}: ${clip(t.title, 60)})`);
    const context = !first && crew.length ? `\n\n(Crew already on this thread: ${crew.join('; ')}.)` : '';
    this.queueCoord(g, th, (first ? `[new request] ${text}` : `[owner] ${text}`) + context, text);
  }

  private touchThread(g: Group, th: Thread, line: string) {
    th.lastActivity = Date.now();
    th.lastLine = replyLine(line);
    g.lastActivity = th.lastActivity;
    g.lastLine = th.lastLine;
  }

  /** The thread's first message: what the owner asked for. */
  private threadAsk(th: Thread): string {
    return this.data.messages.find((m) => m.threadId === th.id && m.role === 'user')?.text || th.title;
  }

  /**
   * Gives a bot its part in a thread: starts its task for this thread (or this plan step), or sends the message to the
   * one it already has. A bot's ask names the bot, so the receiving task knows who wants what.
   */
  private wakeBot(g: Group, th: Thread, botId: string, text: string, from?: Project, item?: PlanItem, said?: ModelPick, note?: string): Promise<Task | undefined> {
    return this.loosely(this.wakeBotInner(g, th, botId, text, from, item, said, note));
  }

  private async wakeBotInner(g: Group, th: Thread, botId: string, text: string, from?: Project, item?: PlanItem, said?: ModelPick, note?: string): Promise<Task | undefined> {
    const bot = this.data.projects.find((p) => p.id === botId);
    if (!bot) return undefined;
    // Your pick for this bot: your words for it, then the coordinator's reading of them, then words for everyone, then your tap.
    const mine = this.ownerPicks.get(th.id);
    const pick = mine?.words.picks[bot.id] || said || item?.model || pickFor(bot.id, mine?.words, mine?.taps);
    // Files you attached in this thread that this bot hasn't got yet go along, copied into its own uploads.
    const files = this.files.share(g.id, bot.id, threadMessages(th, this.data.messages).flatMap((m) => (m.role === 'user' && m.attachments) || []));
    const plain = text.replace(FILES_NOTE_RE, '');
    const ask = (from ? `[from ${from.name} in the thread] ${plain}` : plain) + (note ? `\n\n(${note})` : '');
    const open = item ? undefined : threadTasks(th, this.data.tasks).filter((t) => t.projectId === bot.id).pop();
    if (open) {
      // A pick moves its open work, only when it comes from you (not another bot's ask) and differs.
      if (pick && !from && (pick.agent !== (open.agent || 'claude') || (pick.model && pick.model !== open.model) || (pick.effort && pick.effort !== open.effort)))
        this.setTaskModel(open.id, pick.model || undefined, pick.effort, pick.agent);
      // Waiting on the owner's answer: the ask waits behind it instead of being taken as the answer.
      if (open.question || this.running(open)) this.enqueuePrompt({ projectId: open.projectId, taskId: open.id, text: ask, ...attachedTo(files), kind: 'next' });
      else this.sendTask(open.id, ask, undefined, files);
      if (from) this.askedBy.set(open.id, [...(this.askedBy.get(open.id) || []), from.id]);
      return open;
    }
    const before = (th.plan || []).filter((i) => item?.after?.includes(i.id) && i.taskId).map((i) => {
      const t = this.data.tasks.find((x) => x.id === i.taskId);
      const who = this.data.projects.find((p) => p.id === i.botId)?.name || 'A bot';
      return `- ${who} did "${i.text}": ${t?.summary || t?.line || 'done'}`;
    });
    const root = this.threadAsk(th);
    const brief = [
      `The owner wrote in the group "${g.name}":`,
      `"${root}"`,
      item ? `\nYour step: ${item.text}` : '',
      before.length ? `\nWhat was done before your step:\n${before.join('\n')}` : '',
      from ? `\n${from.name} asks you: ${plain}` : plain !== root ? `\nThen the owner wrote: ${plain}` : '',
      note ? `\n${note}` : '',
    ].filter(Boolean).join('\n') + attachmentNote(files);
    const title = clip(item?.text || (from ? text : th.title), 70);
    const t = await this.startTask(bot, { title, brief, threadId: th.id, ...(item ? { planItemId: item.id } : {}), ...(pick ? { agent: pick.agent, model: pick.model, ...(pick.effort ? { effort: pick.effort } : {}) } : {}) });
    if (item) item.taskId = t.id;
    if (pick) this.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'system', text: `${bot.name} started on ${this.stampOf(t.agent || 'claude', t.model, t.effort).label}${t.effort && this.modelsFor(t.agent || 'claude').find((x) => x.id === t.model)?.efforts.length ? ' · ' + (ALL_EFFORTS.find((e) => e.id === t.effort)?.label || t.effort) : ''}.` });
    if (from) this.askedBy.set(t.id, [from.id]);
    this.touchThread(g, th, `${bot.name} is on it`);
    this.store.changed();
    return t;
  }

  /** Counts one bot-to-bot step. Past the limit the step is held and the thread asks you whether to keep going. */
  private takeStep(th: Thread, held: { from?: string; to: string; text: string }): boolean {
    if (th.steps < th.stepLimit) {
      th.steps++;
      this.store.changed({ threads: [th.id] });
      return true;
    }
    (th.held ||= []).push(held);
    th.question = { text: `The team has used its ${th.stepLimit} steps on this thread. Keep going?`, options: [MORE_STEPS, STOP_STEPS] };
    this.store.changed();
    return false;
  }

  /** Your answer to "keep going?": more steps (and the held asks go out), or stop here. */
  answerThread(threadId: string, answer: string): Thread {
    const th = this.thread(threadId);
    const g = this.group(th.groupId);
    if (!th.question) throw new HttpError(409, 'Nothing to answer');
    th.question = undefined;
    const held = th.held || [];
    th.held = [];
    if (answer === STOP_STEPS) {
      th.stopped = true;
      this.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'system', text: 'Stopped here. Write in the thread to start again.' });
    } else {
      th.stepLimit = th.steps + STEP_LIMIT;
      for (const h of held) {
        if (!this.takeStep(th, h)) break;
        void this.wakeBot(g, th, h.to, h.text, h.from ? this.data.projects.find((p) => p.id === h.from) : undefined);
      }
    }
    this.store.changed();
    return th;
  }

  /** Stops everything working on a thread: the coordinator and every bot's task in it. */
  stopThread(threadId: string): void {
    const th = this.thread(threadId);
    this.halt('coord:' + th.id, 'stopped');
    for (const t of threadTasks(th, this.data.tasks)) if (this.running(t)) this.stopTask(t.id);
    th.stopped = true;
    th.question = undefined;
    th.held = [];
    this.store.changed();
  }

  /** Mark done, from the thread's ⋯ menu: every bot's part is closed (stopped first if working), the way a task's Mark as resolved is. */
  async resolveThread(threadId: string): Promise<void> {
    const th = this.thread(threadId);
    this.halt('coord:' + th.id, 'stopped');
    th.question = undefined;
    th.held = [];
    th.stopped = true;
    for (const t of threadTasks(th, this.data.tasks)) await this.resolveTask(t.id);
    for (const i of th.plan || []) if (i.state !== 'done') i.state = 'done';
    this.store.changed();
  }

  /** A bot asked another bot in its thread (ask_bot). */
  private askBot(t: Task, name: string, ask: string): string {
    const th = t.threadId ? this.threadList.find((x) => x.id === t.threadId) : undefined;
    const g = th && this.groupList.find((x) => x.id === th.groupId);
    if (!th || !g) return 'This task is not in a group thread any more.';
    const members = membersOf(g, this.data.projects);
    const want = String(name || '').replace(/^@/, '').trim().toLowerCase().replace(/[-_]+/g, ' ');
    const target = members.find((b) => b.name.toLowerCase() === want) || members.find((b) => b.name.toLowerCase().startsWith(want));
    if (!target) return `No bot called "${name}" in this group. The bots: ${members.map((b) => b.name).join(', ')}.`;
    if (target.id === t.projectId) return 'That is you. Do it yourself.';
    if (th.stopped) return 'The owner stopped this thread. Finish your own part and stop.';
    const words = String(ask || '').trim();
    if (!words) return 'Say what you need from them.';
    const self = this.store.project(t.projectId);
    this.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, botId: self.id, role: 'assistant', text: `@${target.name} ${words}`, by: this.stampOf(t.agent || 'claude', t.model, t.effort) });
    this.touchThread(g, th, `${self.name}: @${target.name} ${words}`);
    if (!this.takeStep(th, { from: self.id, to: target.id, text: words })) return 'Held: this thread used its steps, so the owner decides whether it goes on. Carry on with your own part.';
    void this.wakeBot(g, th, target.id, words, self);
    return `Asked ${target.name}. Carry on with your own part; their answer comes back to you here.`;
  }

  /** owner: your message, which goes to the whole crew if the router hands it to nobody. */
  private queueCoord(g: Group, th: Thread, prompt: string, owner: string) {
    th.coordBusy = true;
    this.store.changed();
    this.queue('coord:' + th.id, () => this.coordTurn(g, th, prompt, owner));
  }

  /**
   * One turn of the group's router on a thread. It never speaks in the thread: only crew reply (owner's pick,
   * 2026-12-02). It plans or hands your message to one, several or all of the crew; anything it writes is dropped. If
   * it hands it to nobody (or fails), the whole crew gets it, so you always hear from the crew. Whatever goes wrong,
   * the thread never stays looking busy.
   */
  private async coordTurn(g: Group, th: Thread, prompt: string, owner: string) {
    const key = 'coord:' + th.id;
    const routed = { n: 0 };
    try {
      if (!this.groupList.includes(g) || !this.threadList.includes(th)) return;
      th.coordBusy = true;
      const members = membersOf(g, this.data.projects);
      const agent: AgentId = this.agents?.default || 'claude';
      const pick = this.chooseModel(agent, undefined, 'low');
      const dir = path.join(this.store.dir, 'groups', g.id);
      fs.mkdirSync(dir, { recursive: true });
      const abort = new AbortController();
      this.aborts.set(key, abort);
      const system = coordSystem(g, members);
      const res = await this.runEngine({ projectId: g.id }, {
        role: 'lead',
        agent,
        agentKey: await this.agents?.key(agent),
        prompt,
        attachments: [],
        sessionId: th.coordSessionId,
        rulesSent: th.coordSessionRules,
        cwd: dir,
        extraDirs: [],
        model: pick.model,
        effort: pick.effort,
        system,
        tools: this.coordTools(g, th, routed),
        disallowedTools: [],
        mcpServers: {},
        apiKey: await this.secrets.get('claude'),
        canUseTool: async () => ({ allow: false, message: 'The group only plans and hands out work. The bots do it.' }),
        // The router has no voice in the thread: only the crew reply.
        onText: () => undefined,
        onStep: () => undefined,
        onTokens: (sessionId, total) => {
          const used = turnUse(this.coordUse.get(th.id), sessionId, total);
          th.coordTokens = addUse(th.coordTokens, used);
          this.usageLog.add(Date.now(), agent, g.id, undefined, used);
          if (sessionId) this.coordUse.set(th.id, { ...total, sessionId });
          this.store.changed();
        },
        signal: abort.signal,
      });
      th.coordSessionRules = rulesAfter(res, { sessionId: th.coordSessionId, rules: th.coordSessionRules }, system);
      if (res.sessionId) th.coordSessionId = res.sessionId;
      const halted = this.halted.get(key);
      this.halted.delete(key);
      if (res.error && !halted) console.error('[group turn]', th.id, res.error);
      if (halted) routed.n = -1;
    } catch (e) {
      console.error('[group turn]', th.id, e);
    } finally {
      this.aborts.delete(key);
      th.coordBusy = false;
      // Handed to nobody, or it failed: your message goes to the whole crew, so someone always answers.
      // A held step (th.question asks you to keep going) isn't nobody.
      if (routed.n === 0 && !th.question && this.threadList.includes(th) && this.groupList.includes(g) && !th.stopped) {
        const members = membersOf(g, this.data.projects);
        const note = members.length > 1 ? sharedNote(members.map((b) => b.name)) : undefined;
        for (const b of members) await this.wakeBot(g, th, b.id, owner, undefined, undefined, undefined, note);
      }
      this.store.changed();
      if (this.threadList.includes(th)) this.settleThread(th.id);
    }
  }

  /** routed counts the bots it handed work to this turn. */
  private coordTools(g: Group, th: Thread, routed: { n: number }): ToolSpec[] {
    const members = () => membersOf(g, this.data.projects);
    const botNamed = (name: string) => {
      const want = String(name || '').replace(/^@/, '').trim().toLowerCase();
      const b = members().find((x) => x.name.toLowerCase() === want) || members().find((x) => x.name.toLowerCase().startsWith(want));
      if (!b) throw new Error(`No bot called "${name}" in this group. The bots: ${members().map((x) => x.name).join(', ')}.`);
      return b;
    };
    const stepShape = z.object({
      bot: z.string().describe('The bot that owns this step, by its name'),
      step: z.string().describe('What it does, in a short line, like "Pricing page with the new Pro tier, as a PR"'),
      after: z.array(z.number()).optional().describe('Step numbers (from 1) that must be done first. Leave out to start at once.'),
      model: z.string().optional().describe('Only when the owner named a model for this part, like "Sonnet 5.5" or "ChatGPT". Leave out otherwise.'),
      effort: z.string().optional().describe('Only when the owner named an effort for this part, like "high".'),
    });
    return [
      {
        name: 'make_plan',
        description: 'Plan a new request: the fewest steps that get it done, each owned by one bot. Steps without "after" start at once. Shows as a card in the thread.',
        shape: { steps: z.array(stepShape).min(1).max(8) },
        run: async (a) => {
          if (th.plan?.length) return 'This thread has a plan already. Use add_step for new work.';
          const items: PlanItem[] = [];
          for (const [i, s] of (a.steps as { bot: string; step: string; model?: string; effort?: string }[]).entries()) {
            const model = await this.coordPick(s.model, s.effort);
            items.push({ id: 'i' + (i + 1), botId: botNamed(s.bot).id, text: String(s.step).trim().slice(0, 200), state: 'todo' as const, ...(model ? { model } : {}) });
          }
          a.steps.forEach((s: { after?: number[] }, i: number) => {
            const after = (s.after || []).filter((n) => n >= 1 && n <= items.length && n !== i + 1).map((n) => 'i' + n);
            if (after.length) items[i].after = after;
          });
          th.plan = items;
          routed.n += items.length;
          this.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'card', text: 'plan' });
          this.store.changed();
          this.settleThread(th.id);
          return `Planned ${items.length} step${items.length === 1 ? '' : 's'}; the bots are starting. You're done: stop here.`;
        },
      },
      {
        name: 'add_step',
        description: 'Add a step to this thread\'s plan for new work the owner asked for. Counts toward the thread\'s step limit.',
        shape: { step: stepShape },
        run: async (a) => {
          const b = botNamed(a.step.bot);
          const plan = (th.plan ||= []);
          const model = await this.coordPick(a.step.model, a.step.effort);
          const item: PlanItem = { id: 'i' + (plan.length + 1), botId: b.id, text: String(a.step.step).trim().slice(0, 200), state: 'todo', ...(model ? { model } : {}) };
          const after = (a.step.after || []).filter((n: number) => n >= 1 && n <= plan.length).map((n: number) => 'i' + n);
          if (after.length) item.after = after;
          if (!this.takeStep(th, { to: b.id, text: item.text })) return 'Held: this thread used its steps; the owner decides whether it goes on.';
          plan.push(item);
          routed.n++;
          if (!this.data.messages.some((m) => m.threadId === th.id && m.role === 'card' && m.text === 'plan')) this.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, role: 'card', text: 'plan' });
          this.store.changed();
          this.settleThread(th.id);
          return `Added step ${plan.length} for ${b.name}.`;
        },
      },
      {
        name: 'tell_bots',
        description: 'Hand the owner\'s message to the bots who should answer it: one, several, or ["all"] for every bot. Each answers in the thread under its own name. Counts toward the thread\'s step limit.',
        shape: {
          bots: z.array(z.string()).min(1).describe('Bot names, or ["all"] for every bot in the group'),
          text: z.string().describe('The owner\'s message, in their words'),
          model: z.string().optional().describe('Only when the owner named a model, like "Opus 5.5". Leave out otherwise.'),
          effort: z.string().optional().describe('Only when the owner named an effort, like "high".'),
        },
        run: async (a) => {
          const names = (a.bots as string[]).map((x) => String(x).replace(/^@/, '').trim().toLowerCase());
          const all = names.some((x) => x === 'all' || x === 'everyone');
          const list = all ? members() : [...new Map(names.map((x) => botNamed(x)).map((b) => [b.id, b])).values()];
          const pick = await this.coordPick(a.model, a.effort);
          const told: string[] = [];
          const note = list.length > 1 ? sharedNote(list.map((b) => b.name)) : undefined;
          for (const b of list) {
            if (!this.takeStep(th, { to: b.id, text: a.text })) break;
            await this.wakeBot(g, th, b.id, String(a.text), undefined, undefined, pick, note);
            routed.n++;
            told.push(b.name);
          }
          if (!told.length) return 'Held: this thread used its steps; the owner decides whether it goes on.';
          return `Told ${told.join(', ')}. You're done: stop here.`;
        },
      },
    ];
  }

  /**
   * After any change on a thread's work: marks plan steps done when their task is Ready or Resolved, starts steps whose
   * earlier steps are done, and marks the plan finished once every step is done.
   */
  private settleThread(threadId: string) {
    const th = this.threadList.find((x) => x.id === threadId);
    const g = th && this.groupList.find((x) => x.id === th.groupId);
    if (!th || !g) return;
    const plan = th.plan || [];
    for (const i of plan) {
      const t = i.taskId ? this.data.tasks.find((x) => x.id === i.taskId) : undefined;
      if (t && i.state !== 'done' && (t.status === 'ready' || t.status === 'done')) i.state = 'done';
      if (i.taskId && !t && i.state !== 'done') i.state = 'done';
    }
    if (!th.stopped) {
      for (const i of plan) {
        if (i.state !== 'todo') continue;
        if ((i.after || []).some((id) => plan.find((x) => x.id === id)?.state !== 'done')) continue;
        i.state = 'live';
        void this.wakeBot(g, th, i.botId, i.text, undefined, i);
      }
    }
    // Every step done: each bot already said what it did under its own name, so there is no group summary on top
    // (only the crew reply in a thread).
    if (plan.length && plan.every((i) => i.state === 'done')) th.summarized = true;
    this.store.changed();
  }

  /** A thread task's turn ended: its reply goes in the thread under its bot and a bot that asked hears back. */
  private threadReply(t: Task, reply?: Message) {
    const th = t.threadId ? this.threadList.find((x) => x.id === t.threadId) : undefined;
    const g = th && this.groupList.find((x) => x.id === th.groupId);
    if (!th || !g) return;
    const bot = this.data.projects.find((p) => p.id === t.projectId);
    if (reply && !reply.progress && reply.text.trim()) {
      // Bots sometimes mistype another bot's name ("@Surfers Social Murf"); put the real one back.
      const said = fixMentions(reply.text, membersOf(g, this.data.projects));
      this.addMessage({ projectId: g.id, groupId: g.id, threadId: th.id, botId: t.projectId, role: 'assistant', text: said, ...(reply.by ? { by: reply.by } : {}) });
      this.touchThread(g, th, `${bot?.name || 'A bot'}: ${said}`);
      // Bots that asked this one get its answer, unless they're done.
      const askers = this.askedBy.get(t.id) || [];
      this.askedBy.delete(t.id);
      for (const id of askers) {
        const theirs = threadTasks(th, this.data.tasks).filter((x) => x.projectId === id).pop();
        if (!theirs || theirs.status === 'done' || !bot) continue;
        const text = `[from ${bot.name} in the thread] ${said}`;
        if (theirs.question || this.running(theirs)) this.enqueuePrompt({ projectId: theirs.projectId, taskId: theirs.id, text, kind: 'next' });
        else this.sendTask(theirs.id, text);
      }
    }
  }

  // ---------- stop and delete ----------

  /** Stops the lead and every running task of a project or bot. */
  stopProject(id: string): void {
    const p = this.store.project(id);
    this.pauseQueued(p.id, undefined);
    this.halt('lead:' + p.id, 'stopped');
    for (const t of this.tasksOf(p.id)) {
      this.pauseQueued(p.id, t.id);
      if (this.running(t)) this.halt(t.id, 'stopped');
    }
    this.store.changed();
  }

  stopTask(id: string): void {
    const t = this.store.task(id);
    this.pauseQueued(t.projectId, t.id);
    if (t.waitingFor) {
      t.waitingFor = undefined;
      t.busy = false;
      this.setQuestion(t, { kind: 'error', text: 'You stopped this task.', options: ['Continue'] });
      return;
    }
    if (this.running(t)) this.halt(t.id, 'stopped');
  }

  /** Removes a task, its chat and its worktrees. The branch stays in your repos. */
  async deleteTask(id: string): Promise<void> {
    const t = this.store.task(id);
    this.jobs.stopForTask(t.id);
    if (this.running(t)) this.halt(t.id, 'deleted');
    await this.chains.get('task:' + t.id);
    for (const w of t.worktrees.filter((x) => !x.merged && !x.removed && !x.inPlace)) await removeWorktree(w.folderPath, w.path);
    // The task folder's entries point at copies or your folders: take the links away before the folder goes.
    for (const w of t.worktrees) this.unlinkCopy(t, w);
    this.removeDir(t.dir);
    this.removeScratch(t);
    for (const o of this.tasksOf(t.projectId)) {
      if (o.overlaps) o.overlaps = o.overlaps.filter((x) => x.taskId !== t.id);
      if (o.overlaps && !o.overlaps.length) delete o.overlaps;
      if (o.waitingFor === t.id) o.waitingFor = undefined;
    }
    this.data.tasks = this.data.tasks.filter((x) => x.id !== t.id);
    this.data.messages = this.data.messages.filter((m) => m.taskId !== t.id && m.cardTaskId !== t.id);
    if (this.data.queued) this.data.queued = this.data.queued.filter((q) => q.taskId !== t.id);
    // A pull request other tasks track too stays, theirs now.
    for (const r of this.data.prs.filter((x) => prOfTask(x, t.id))) {
      const others = (r.alsoTasks || []).filter((x) => x !== t.id);
      if (r.taskId === t.id && others.length) r.taskId = others.shift()!;
      if (others.length) r.alsoTasks = others;
      else delete r.alsoTasks;
    }
    this.data.prs = this.data.prs.filter((r) => r.taskId !== t.id);
    this.chains.delete('task:' + t.id);
    this.finished.delete(t.id);
    this.halted.delete(t.id);
    this.store.changed();
    this.checkScheduled();
    this.startWaiting();
  }

  /** Removes a project or bot with its chats, tasks, memory and worktrees. Your folders and branches stay. */
  async deleteProject(id: string): Promise<void> {
    const p = this.store.project(id);
    this.halt('lead:' + p.id, 'deleted');
    await this.chains.get('lead:' + p.id);
    for (const t of this.tasksOf(p.id)) await this.deleteTask(t.id);
    this.data.projects = this.data.projects.filter((x) => x.id !== p.id);
    for (const g of this.groupList) g.members = g.members.filter((id) => id !== p.id);
    this.data.messages = this.data.messages.filter((m) => m.projectId !== p.id);
    if (this.data.queued) this.data.queued = this.data.queued.filter((q) => q.projectId !== p.id);
    this.data.notes = this.data.notes.filter((n) => n.projectId !== p.id);
    this.memory.dropProject(p.id);
    this.dataStores.dropProject(p.id);
    this.routines.removeForProject(p.id);
    this.data.prs = this.data.prs.filter((r) => r.projectId !== p.id);
    this.removeDir(path.join(this.store.dir, 'projects', p.id));
    this.removeDir(path.join(this.store.dir, 'worktrees', p.id));
    this.removeDir(this.files.dirOf(p.id));
    this.chains.delete('lead:' + p.id);
    this.halted.delete('lead:' + p.id);
    this.store.changed();
  }

  /**
   * Everything the app knows, as plain JSON any tool can read: projects and bots with their chats, tasks,
   * memory and App data, plus your MCP server list. Keys, sign-ins and server secrets stay in the Keychain.
   */
  exportAll(): object {
    const d = this.data;
    return {
      app: 'Surfers',
      exportedAt: new Date().toISOString(),
      about: 'Memory, chats and tasks belong to each project, not to an AI. Secrets and sign-ins are not included.',
      projects: d.projects.map((p) => ({
        name: p.name,
        kind: p.kind || 'project',
        job: p.job,
        agent: p.agent || 'claude',
        model: p.model,
        folders: p.folders.map((f) => f.path),
        memory: this.memory.lib(p.id).unsorted.map((n) => n.text),
        memoryFiles: this.memory.lib(p.id).own.map((f) => ({ path: f.path, title: f.title, summary: f.summary, notes: this.memory.notesOf(f.id).map((n) => n.text) })),
        chat: d.messages.filter((m) => m.projectId === p.id && !m.taskId && (m.role === 'user' || m.role === 'assistant')).map((m) => ({ from: m.role === 'user' ? 'you' : 'agent', text: m.text, at: new Date(m.at).toISOString() })),
        tasks: this.tasksOf(p.id).map((t) => ({ title: t.title, brief: t.brief, status: t.status, agent: t.agent || 'claude', branch: t.branch, summary: t.summary })),
        ...(this.dataStores.hasData(p.id) ? { dataStore: this.dataStores.get(p.id) } : {}),
      })),
      sharedMemory: this.memory.lib('').shared.map((f) => ({ path: f.path, title: f.title, summary: f.summary, notes: this.memory.notesOf(f.id).map((n) => n.text) })),
      mcpServers: (d.mcpServers || []).map((m) => ({ name: m.name, kind: m.kind, url: m.url, command: m.command, args: m.args, needs: m.secrets })),
    };
  }

  /** A project's kept memory as Markdown, for Export in Memory. */
  memoryMarkdown(projectId: string): { name: string; text: string } {
    const p = this.store.project(projectId);
    return { name: p.name, text: this.memory.markdown(p) };
  }

  /** Delete everything: every project and bot (their chats, tasks, memory, App data and the copies tasks made) and the MCP list. Your folders, branches, keys and sign-ins stay. */
  async deleteAll(): Promise<void> {
    for (const p of [...this.data.projects]) await this.deleteProject(p.id);
    this.data.mcpServers = [];
    this.data.settings = { ...this.data.settings, tipsSeen: [] };
    this.store.changed();
  }

  /** The folder "Show in Finder" opens: one of the project's folders, or a task's working folder. */
  folderToShow(kind: 'project' | 'task', id: string, wanted?: string): string {
    if (kind === 'task') {
      const t = this.store.task(id);
      if (!fs.existsSync(t.dir)) throw new HttpError(404, 'This task has no folder any more');
      return t.dir;
    }
    const p = this.store.project(id);
    const f = wanted ? p.folders.find((x) => x.path === wanted) : p.folders[0];
    if (!f) throw new HttpError(400, p.folders.length ? 'That folder is not part of this project' : 'This one has no folders');
    return f.path;
  }

  private running(t: Task): boolean {
    return t.busy || this.waiters.has(t.id) || this.aborts.has('task:' + t.id);
  }

  private leadRunning(p: Project): boolean {
    return p.leadBusy || (this.leadTurnsLeft.get(p.id) || 0) > 0 || this.aborts.has('lead:' + p.id);
  }

  private leadTurnQueued(p: Project): boolean {
    return (this.leadTurnsLeft.get(p.id) || 0) > 1;
  }

  private queueLead(p: Project, fn: () => Promise<void>) {
    this.leadTurnsLeft.set(p.id, (this.leadTurnsLeft.get(p.id) || 0) + 1);
    p.leadBusy = true;
    this.store.changed();
    this.queue('lead:' + p.id, async () => {
      try {
        await fn();
      } finally {
        const n = (this.leadTurnsLeft.get(p.id) || 1) - 1;
        if (n > 0) this.leadTurnsLeft.set(p.id, n);
        else this.leadTurnsLeft.delete(p.id);
        if (!n && p.leadBusy && !this.aborts.has('lead:' + p.id)) {
          p.leadBusy = false;
          this.store.changed();
        }
      }
    });
  }

  /** Aborts a lead ("lead:<id>") or a task (its id), and releases a question it is waiting on. */
  private halt(key: string, why: 'stopped' | 'deleted' | 'interjected') {
    const abort = this.aborts.get(key.startsWith('lead:') ? key : 'task:' + key);
    if (!abort && !this.waiters.has(key)) return;
    this.halted.set(key, why);
    abort?.abort();
    const w = this.waiters.get(key);
    if (w) {
      this.waiters.delete(key);
      const t = this.data.tasks.find((x) => x.id === key);
      if (t) t.question = undefined;
      w.resolve('Stop');
    }
  }

  /** Deletes a folder the app made, never anything outside its data folder. */
  private removeDir(dir: string) {
    if (!inside(this.store.dir, dir) || path.resolve(dir) === path.resolve(this.store.dir)) return;
    clearTemp(dir);
  }

  // ---------- helpers ----------

  private tasksOf(projectId: string) {
    return this.data.tasks.filter((t) => t.projectId === projectId);
  }

  /** The project's attachments folder, once something was attached. */
  private uploadsDir(projectId: string): string[] {
    const d = this.files.dirOf(projectId);
    return fs.existsSync(d) ? [d] : [];
  }

  /** Whether a task hangs under a message of yours in its crew's own chat (not a routine run, not group work). */
  private inCrewChat(t: Task): boolean {
    if (t.threadId || !t.fromMessageId) return false;
    const from = this.data.messages.find((m) => m.id === t.fromMessageId);
    return !!from && from.role === 'user' && !from.taskId && !from.threadId && from.projectId === t.projectId;
  }

  /**
   * Work started from the crew's own chat tells you there, as the crew, when it is done or waits on you (Message.news,
   * shared/crew-chat.ts). Only work that hangs under a message of yours: routine runs speak through their own card,
   * and group work through its thread. Returns whether it said something (or will, when the turn ends).
   */
  private crewNews(t: Task, kind: CrewNews['kind'], text: string, ask?: string): boolean {
    if (!this.inCrewChat(t)) return false;
    // A question reads as one plain line; a summary keeps its own words, minus any choice or next-step block.
    const said = kind === 'ask' ? replyText(text).trim() : stripBlocks(text).trim();
    if (!said) return false;
    // A plain chat gets what the task itself said, in full, when its turn ends (plainReply): the summary, or the
    // pick it waits on, would only say it twice. They wait as the fallback for a turn that ends without a word.
    if ((kind === 'done' || ask === 'pick') && chatShape(this.store.project(t.projectId)) === 'plain') {
      if (this.plainTold.has(t.id)) return true;
      if (this.aborts.has('task:' + t.id)) {
        this.plainWaiting.set(t.id, { kind, text: said, ...(ask ? { ask } : {}) });
        return true;
      }
    }
    this.addMessage({ projectId: t.projectId, role: 'assistant', text: said, fromTask: { id: t.id, title: t.title }, news: { kind, ...(ask ? { ask } : {}) } });
    return true;
  }

  /**
   * A task's turn ended in a plain crew chat (chatShape: a crew with no repo): its reply goes in the chat in full,
   * as the crew, like a thread task's reply goes in its thread. With no reply, the summary or pick that waited goes
   * instead. drop: the turn was stopped or sent back for its options, so nothing is said.
   */
  private plainReply(t: Task, reply: Message | undefined, drop: boolean) {
    const waiting = this.plainWaiting.get(t.id);
    this.plainWaiting.delete(t.id);
    if (drop || !this.inCrewChat(t)) return;
    const p = this.store.project(t.projectId);
    const fromTask = { id: t.id, title: t.title };
    // The crew got a repo mid-turn: its chat has rows to open again, so only a summary that waited is said.
    if (chatShape(p) === 'plain' && reply && !reply.progress && reply.text.trim()) {
      this.addMessage({ projectId: t.projectId, role: 'assistant', text: reply.text, fromTask, news: { kind: 'said' }, ...(reply.by ? { by: reply.by } : {}) });
      this.plainTold.add(t.id);
      const line = replyText(reply.text);
      // The sidebar row reads what the crew just said, as after any reply of its own.
      this.touch(p, line, t);
      p.pending.push(`Task "${t.title}" (${t.id}) said this to the owner in the chat, in your name: ${line.length > 600 ? line.slice(0, 600) + '…' : line} The owner answers in this chat: pass an answer on to the task.`);
    } else if (waiting) {
      this.addMessage({ projectId: t.projectId, role: 'assistant', text: waiting.text, fromTask, news: { kind: waiting.kind, ...(waiting.ask ? { ask: waiting.ask } : {}) } });
    }
  }

  private addMessage(m: Omit<Message, 'id' | 'at'>): Message {
    const msg = { ...m, id: newId('m'), at: Date.now() };
    if (m.role === 'user' && !m.groupId) {
      // Replying directly in chat supersedes any open form so it collapses quietly instead of lingering.
      for (const x of this.data.messages) {
        if (x.role === 'form' && x.form?.status === 'open' && x.projectId === m.projectId && (x.taskId || '') === (m.taskId || '')) {
          x.form.status = 'dismissed';
        }
      }
      if (m.taskId) {
        const t = this.data.tasks.find((x) => x.id === m.taskId);
        if (t?.question?.kind === 'form') t.question = undefined;
      }
    }
    // You wrote while the agent is still at work (an answer to its question, say): its live steps move
    // below your message and carry on there, so what it does next reads in order.
    if (m.role === 'user') {
      const i = this.data.messages.findIndex((x) => x.role === 'run' && x.run?.live && x.projectId === m.projectId && x.taskId === m.taskId);
      if (i >= 0) {
        const [live] = this.data.messages.splice(i, 1);
        this.data.messages.push(msg, live);
        this.store.changed();
        this.store.keepNow('messages', msg);
        return msg;
      }
    }
    // A card or line made while the agent works (a question to another crew member, a memory line, an artifact, a
    // form) goes above its live run, so the run stays the chat's last item. After the run, it turned on the chat's
    // second working line under the run's own, often with the same words, until the agent's next step.
    if (QUIET_ROLES.has(m.role) && !m.groupId && !m.threadId) {
      const i = this.data.messages.findIndex((x) => x.role === 'run' && x.run?.live && x.projectId === m.projectId && (x.taskId || '') === (m.taskId || '') && !x.groupId && !x.threadId);
      const later = i >= 0 && this.data.messages.slice(i + 1).some((x) => x.projectId === m.projectId && (x.taskId || '') === (m.taskId || '') && (x.role === 'user' || x.role === 'assistant'));
      // Words written after the run stay before what follows them: only a run that is still last is kept last.
      if (i >= 0 && !later) {
        this.data.messages.splice(i, 0, msg);
        this.store.changed();
        return msg;
      }
    }
    this.data.messages.push(msg);
    this.store.changed();
    // What you typed is on disk before the answer goes back, so a crash right after never loses it.
    if (m.role === 'user') this.store.keepNow('messages', msg);
    return msg;
  }

  /** One turn's phases, shown as a message right after what started the turn. */
  private startRun(where: { projectId: string; taskId?: string }): RunTracker {
    const msg = this.addMessage({ ...where, role: 'run', text: '', run: newRun() });
    const tracker = new RunTracker(msg.run!, () => this.store.changed(this.runHints.get(tracker)));
    this.runMessages.set(tracker, msg.id);
    return tracker;
  }

  /** Ends a run; drops it when the turn had nothing to show, like a quick answer. */
  private endRun(tracker: RunTracker, cut?: Run['cut']) {
    const id = this.runMessages.get(tracker);
    this.runMessages.delete(tracker);
    if (!tracker.end(cut)) this.data.messages = this.data.messages.filter((m) => m.id !== id);
    this.store.changed();
  }

  /** Ends the runs still going in one chat, after a turn failed in a way the turn itself could not handle. */
  private endRunsOf(where: { projectId: string; taskId?: string }, cut: Run['cut']) {
    for (const [tracker, id] of [...this.runMessages]) {
      const m = this.data.messages.find((x) => x.id === id);
      if (!m || (m.projectId === where.projectId && (m.taskId || '') === (where.taskId || ''))) this.endRun(tracker, cut);
    }
  }

  /**
   * The live run is always the last thing in its chat while the agent works, so what it is doing now
   * shows at the bottom. When the agent wrote something mid-turn and then carries on, the run moves
   * below what it wrote. Its final reply stays below it, because nothing moves the run after that.
   */
  private keepRunLast(tracker: RunTracker) {
    const id = this.runMessages.get(tracker);
    const i = this.data.messages.findIndex((m) => m.id === id);
    if (i < 0) return;
    const m = this.data.messages[i];
    const later = this.data.messages.slice(i + 1).some((x) => x.projectId === m.projectId && (x.taskId || '') === (m.taskId || ''));
    if (!later) return;
    this.data.messages.splice(i, 1);
    this.data.messages.push(m);
  }

  private runMessages = new Map<RunTracker, string>();
  /** While set, a run's change touched only these items (Store.changed hint, for the phone's delta). */
  private runHints = new Map<RunTracker, DirtyHint>();

  /**
   * A step or a thought: the run's message, its chat's project and task, and the texts it just marked as progress
   * notes are all that changed since the last changed() (each onStep and onThinking below), so the phone's delta
   * looks only at those.
   */
  private hinted(run: RunTracker, where: { projectId: string; taskId?: string }, marked: Message[], fn: () => void) {
    const id = this.runMessages.get(run);
    if (!id) return fn();
    this.runHints.set(run, { messages: [id, ...marked.map((m) => m.id)], projects: [where.projectId], ...(where.taskId ? { tasks: [where.taskId] } : {}) });
    try {
      fn();
    } finally {
      this.runHints.delete(run);
    }
  }

  /**
   * Runs one turn. Its AI's plan limits come back as they change (plan-usage.ts); while one is reached the turn waits
   * for the reset, and a task the limit cut short carries on after it.
   */
  private async runEngine(where: { projectId: string; taskId?: string }, req: TurnRequest): Promise<TurnResult> {
    const agent: AgentId = req.agent || 'claude';
    // A model the AI dropped since the last turn: carry on with its default (fitModel says so in the chat).
    if (req.model) req = { ...req, model: this.fitModel(where) ?? req.model };
    const res = await this.runLimited(where, req);
    // Its sign-in expired (any turn: a chat, a task, a group thread, a crew question): Settings and the model picker
    // say so until you sign in again. Never retried here, and never read as a dropped model.
    if (res.signIn && !req.signal.aborted) this.agents?.signInFailed(agent);
    if (res.signIn) return res;
    // Refused for its model: the plan or the AI's maker changed it just now. Ask for the list again and, if the model
    // is gone, run the turn once more on the default.
    if (!res.error || !req.model || req.signal.aborted || !modelRefused(res.error) || !this.agents) return res;
    await this.agents.refreshModels(agent, true).catch(() => undefined);
    const now = this.fitModel(where);
    if (now === undefined || now === req.model) return res;
    return this.runLimited(where, { ...req, model: now, sessionId: res.sessionId || req.sessionId });
  }

  private setHealth(where: { projectId: string; taskId?: string }, health?: RunHealth) {
    if (where.taskId) {
      const t = this.data.tasks.find((x) => x.id === where.taskId);
      if (!t) return;
      if (health) t.liveHealth = health;
      else delete t.liveHealth;
    } else {
      const p = this.data.projects.find((x) => x.id === where.projectId);
      if (!p) return;
      if (health) p.leadHealth = health;
      else delete p.leadHealth;
    }
    this.store.changed();
  }

  /**
   * Wraps one engine run with a stall/slow watchdog and automatic exponential-backoff retries on transient
   * provider errors (500/502/503/529 overloaded, network drops) across all 5 engines.
   */
  private async runWithHealthAndRetry(where: { projectId: string; taskId?: string }, req: TurnRequest): Promise<TurnResult> {
    const delays = this.retryDelays;
    const slowMs = this.watchdogSlowMs;
    const stallMs = this.watchdogStallMs;
    const checkEvery = Math.min(5_000, Math.max(15, Math.floor(slowMs / 2)));
    let cur = req;
    try {
      for (let attempt = 0; ; attempt++) {
        let lastEventAt = Date.now();
        let phase: RunHealth['phase'] = 'active';
        // A tool call is open from its step until the next thing the AI says or does.
        let toolOpen = false;
        let long = false;
        const beat = (detail?: string) => {
          lastEventAt = Date.now();
          long = false;
          if (phase !== 'active') {
            phase = 'active';
            this.setHealth(where, { phase: 'active', since: lastEventAt, lastEventAt });
          }
          if (detail && !where.taskId) {
            const p = this.data.projects.find((x) => x.id === where.projectId);
            if (p && (!p.leadStep || p.leadStep === 'Thinking' || p.leadStep === 'Writing reply')) {
              p.leadStep = detail;
              this.store.changed();
            }
          }
        };
        this.setHealth(where, { phase: 'active', since: lastEventAt, lastEventAt });
        const timer = setInterval(() => {
          // Waiting on user input (question/permission) or aborted: never mark as slow or stalled.
          if (cur.signal.aborted || (where.taskId && this.waiters.has(where.taskId))) {
            lastEventAt = Date.now();
            return;
          }
          if (phase === 'retrying') return;
          const silent = Date.now() - lastEventAt;
          // A command that runs for minutes says nothing meanwhile: that isn't "waiting on the AI".
          if (toolOpen && silent < this.watchdogToolMs) return;
          if (phase === 'stalled' && !long && silent >= Math.max(stallMs, this.watchdogNotifyMs)) {
            long = true;
            this.setHealth(where, { phase: 'stalled', since: lastEventAt, lastEventAt, long: true });
          } else if (silent >= stallMs && phase !== 'stalled') {
            phase = 'stalled';
            this.setHealth(where, { phase: 'stalled', since: lastEventAt, lastEventAt });
          } else if (silent >= slowMs && phase === 'active') {
            phase = 'slow';
            this.setHealth(where, { phase: 'slow', since: lastEventAt, lastEventAt });
          }
        }, checkEvery);
        timer.unref?.();
        let res: TurnResult;
        // The words being written go to open windows as they come (M06); the saved message replaces them.
        // Only a chat's own turn writes live into it (lead, task, a thread's coordinator): a side turn such as a crew
        // member answering another (ask_crew) has no key, so its private words never show in a chat.
        const liveKey = this.liveKeyOf.get(cur.signal);
        const live = liveKey ? this.live.turn(liveKey) : NO_LIVE;
        try {
          res = await this.runRecorded(where, {
            ...cur,
            onTextDelta: (chunk) => {
              toolOpen = false;
              beat();
              live.delta(chunk);
              cur.onTextDelta?.(chunk);
            },
            onText: (s) => {
              toolOpen = false;
              beat();
              const n = this.data.messages.length;
              cur.onText(s);
              const m = this.data.messages[this.data.messages.length - 1];
              if (this.data.messages.length > n && m?.role === 'assistant' && m.text === s) live.saved(m.id, s);
              else live.clear();
            },
            onStep: (s, tool, id) => {
              toolOpen = !!tool;
              beat();
              live.clear();
              cur.onStep(s, tool, id);
            },
            onThinking: (s) => {
              toolOpen = false;
              beat();
              cur.onThinking?.(s);
            },
            onActivity: (detail) => {
              beat(detail);
              cur.onActivity?.(detail);
            },
            onRetry: (info) => {
              // The engine asks again from the start: what it had written so far is gone.
              live.clear();
              lastEventAt = Date.now();
              phase = 'retrying';
              this.setHealth(where, {
                phase: 'retrying',
                since: lastEventAt,
                lastEventAt,
                attempt: info.attempt,
                maxAttempts: info.max,
                retryAt: info.waitMs ? lastEventAt + info.waitMs : undefined,
                reason: info.reason,
              });
              cur.onRetry?.(info);
            },
          });
        } finally {
          clearInterval(timer);
          live.end();
        }
        if (
          !res.error ||
          res.signIn ||
          cur.signal.aborted ||
          attempt >= delays.length ||
          planLimit(res.error) ||
          modelRefused(res.error) ||
          !isTransientError(res.error)
        ) {
          return res;
        }
        const delay = delays[attempt];
        const now = Date.now();
        this.setHealth(where, {
          phase: 'retrying',
          since: now,
          lastEventAt: now,
          attempt: attempt + 1,
          maxAttempts: delays.length,
          retryAt: now + delay,
          reason: res.error.slice(0, 140),
        });
        await new Promise<void>((resolve) => {
          const done = () => (clearTimeout(t), cur.signal.removeEventListener('abort', done), resolve());
          const t = setTimeout(done, delay);
          t.unref?.();
          cur.signal.addEventListener('abort', done, { once: true });
        });
        if (cur.signal.aborted) return { sessionId: res.sessionId || cur.sessionId, error: 'Stopped' };
        cur = { ...cur, sessionId: res.sessionId || cur.sessionId };
      }
    } finally {
      this.setHealth(where, undefined);
    }
  }

  /** Every run in a project with git folders commits as its Commits as: set in the environment, told in the brief, changeable by a tool. */
  private async withCommitAs(p: Project, req: TurnRequest): Promise<TurnRequest> {
    if (!p.folders.some((f) => f.isGit)) return req;
    const v = await this.commitAsView(p.id).catch(() => undefined);
    if (!v) return req;
    const who = { name: v.current.name, email: v.current.email };
    return {
      ...req,
      env: { ...req.env, ...agentGitEnv(), ...commitEnv(who) },
      system: req.system + '\n\n' + commitBrief(who, v.current.from) + (v.warn ? ' Warning for the owner: ' + v.warn : ''),
      tools: [...(req.tools || []).filter((x) => x.name !== 'set_commit_identity'), this.commitTool(p)],
    };
  }

  private async runLimited(where: { projectId: string; taskId?: string }, req: TurnRequest): Promise<TurnResult> {
    // Claude Code summarises a session's older part once it passes the window, so no session grows without limit.
    req = { ...req, claudeVia: this.data.settings?.claudeVia || 'api-key', env: { ...compactEnv(req.role), ...req.env } };
    const owner = this.data.projects.find((x) => x.id === where.projectId);
    if (owner) req = await this.withCommitAs(owner, req);
    const usage = this.usage;
    if (!usage) return this.runWithHealthAndRetry(where, req);
    const agent: AgentId = req.agent || 'claude';
    req = { ...req, onRateLimit: (info) => usage.claudeEvent(info), onCodexLimits: (p) => usage.codexUpdate(p) };
    const t = where.taskId ? this.data.tasks.find((x) => x.id === where.taskId) : undefined;
    const p = this.data.projects.find((x) => x.id === where.projectId);
    let waited = false;
    const onWait = (until: number) => {
      waited = true;
      if (t) {
        t.line = `Paused by your ${AGENTS[agent].label} limit. Picks up at ${resetLabel(until)}.`;
        t.updatedAt = Date.now();
      } else if (p) p.leadStep = `Paused until ${resetLabel(until)}`;
      this.store.changed();
    };
    for (let tries = 0; ; tries++) {
      // Out of plan usage: wait for the reset. The task stays Working and says why.
      await usage.hold(agent, req.signal, onWait);
      if (req.signal.aborted) return { sessionId: req.sessionId, error: 'Stopped' };
      if (waited) {
        if (t) t.line = 'Picking up where it stopped.';
        else if (p) p.leadStep = '';
        waited = false;
        this.store.changed();
      }
      const res = await this.runWithHealthAndRetry(where, req);
      usage.afterTurn(agent);
      // A task the limit cut short carries on in the same session after the reset. A lead holds your message instead.
      const cut = !!res.error && !req.signal.aborted && !!t && (!!usage.limited(agent) || !!planLimit(res.error));
      if (!cut || tries >= 5) return res;
      if (!usage.limited(agent)) {
        const at = planLimit(res.error!)?.resetAt;
        if (!at) return res;
        await new Promise<void>((r) => {
          const done = () => (clearTimeout(timer), r());
          const timer = setTimeout(done, Math.max(1000, at - Date.now() + 5000));
          req.signal.addEventListener('abort', done, { once: true });
          onWait(at);
        });
        if (req.signal.aborted) return { sessionId: res.sessionId, error: 'Stopped' };
      }
      req = { ...req, sessionId: res.sessionId || req.sessionId, prompt: 'Your plan limit has reset. Carry on where you stopped.', attachments: [] };
    }
  }

  /** Runs one turn. In developer mode, while recording is on, the raw requests are recorded and the turn's last reply links to them. */
  private async runRecorded(where: { projectId: string; taskId?: string }, req: TurnRequest): Promise<TurnResult> {
    // Runs on your Claude Code sign-in are never recorded: its requests carry your plan's sign-in, which the app must not handle.
    const rec = this.recorder && req.claudeVia === 'api-key' && (req.agent || 'claude') === 'claude' ? await this.recorder.begin(where.projectId, await this.secretValues(req)) : null;
    if (!rec) return this.engine.run(req);
    const started = Date.now();
    try {
      return await this.engine.run({ ...req, baseUrl: rec.baseUrl });
    } finally {
      rec.stop();
      for (let i = this.data.messages.length - 1; i >= 0; i--) {
        const m = this.data.messages[i];
        if (m.at < started) break;
        if (m.projectId === where.projectId && m.taskId === where.taskId && m.role === 'assistant' && !m.progress) {
          m.rec = rec.id;
          break;
        }
      }
    }
  }

  /** What recordings must not contain: the API key, git sign-ins, and the values given to this turn's MCP servers. */
  private async secretValues(req: TurnRequest): Promise<{ value: string; label: string }[]> {
    const out = [{ value: req.apiKey || '', label: 'Claude API key' }];
    out.push({ value: (await ghToken(this.gh)) || '', label: 'GitHub sign-in' });
    out.push({ value: (await this.secrets.get('bitbucket')) || '', label: 'Bitbucket sign-in' });
    for (const [name, c] of Object.entries(req.mcpServers || {})) {
      for (const v of Object.values('env' in c ? c.env : c.headers)) out.push({ value: v.replace(/^Bearer\s+/i, ''), label: name + ' secret' });
    }
    return out.filter((s) => s.value);
  }

  private touch(p: Project, line: string, t?: Task) {
    // A bot's work for a group thread shows in the thread: its sidebar row stays on its own chat.
    if (t?.threadId) return;
    p.lastActivity = Date.now();
    p.lastLine = replyLine(line);
  }

  /**
   * Queues a turn of a task. It is busy from now on, not only once the turn starts: a turn can wait behind the one
   * ending (its engine closing, overlap checks) or a copy being made again, and the chat shows it working meanwhile.
   */
  private queueTurn(t: Task, fn: () => Promise<void>) {
    this.turnsLeft.set(t.id, (this.turnsLeft.get(t.id) || 0) + 1);
    t.busy = true;
    this.store.changed();
    this.queue('task:' + t.id, async () => {
      try {
        await fn();
      } finally {
        const n = (this.turnsLeft.get(t.id) || 1) - 1;
        if (n > 0) this.turnsLeft.set(t.id, n);
        else this.turnsLeft.delete(t.id);
        // A turn that never started (its copy could not be made) must not leave the task looking busy.
        if (!n && t.busy && !this.aborts.has('task:' + t.id)) {
          t.busy = false;
          this.store.changed();
        }
      }
    });
  }

  /** Another turn of this task waits behind the running one: you wrote while it was ending. */
  private turnQueued(t: Task): boolean {
    return (this.turnsLeft.get(t.id) || 0) > 1;
  }

  /** Runs turns for the same session one after another. */
  private queue(key: string, fn: () => Promise<void>) {
    const prev = this.chains.get(key) || Promise.resolve();
    const next = prev.then(fn).catch((e) => {
      console.error('[turn]', key, e);
    });
    this.chains.set(key, next);
  }
}

/**
 * Transient provider / network errors that are safe to retry automatically with exponential backoff
 * (5xx, 529 overloaded, connection drops). Never retries auth errors, plan limits, model refusals, or manual stops.
 */
export function isTransientError(error: string): boolean {
  if (!error || /^stopped$/i.test(error.trim())) return false;
  if (/\b(401|403|404|invalid api key|unauthorized|authentication|not logged in|not signed in)\b/i.test(error)) return false;
  return /\b(500|502|503|504|529)\b|overloaded|service unavailable|bad gateway|internal server error|temporarily unavailable|econnreset|etimedout|econnrefused|enotfound|socket hang up|fetch failed|network error|connection reset|stream ended|unexpected eof/i.test(error);
}

/**
 * Reads an agent's error as "out of plan usage", and when it ends if it says. The wording each agent uses is
 * matched loosely: Claude Code has said "usage limit reached|<epoch seconds>" and "limit reached ∙ resets 3pm";
 * Codex "You've hit your usage limit … try again in 2 hours"; Gemini "429 RESOURCE_EXHAUSTED" or "quota".
 */
export function planLimit(error: string, now = Date.now()): { resetAt?: number } | null {
  if (!/usage limit|plan limit|rate limit|limit reached|hit your (usage )?limit|quota|resource_exhausted|too many requests|\b429\b|out of (credits|usage)/i.test(error)) return null;
  const epoch = error.match(/\|(\d{10})\b/);
  if (epoch) return { resetAt: Number(epoch[1]) * 1000 };
  const iso = error.match(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))\b/);
  if (iso) {
    const ms = Date.parse(iso[1]);
    if (Number.isFinite(ms) && ms > now) return { resetAt: ms };
  }
  const sec = error.match(/\b(?:retry[- ]after[:\s]+|in\s+)(\d+)\s*s(?:ec(?:ond)?s?)?\b/i);
  if (sec) return { resetAt: now + Number(sec[1]) * 1000 };
  const inN = [...error.matchAll(/\bin\s+(?:(\d+)\s*days?)?\s*(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?/gi)].find((x) => x[1] || x[2] || x[3]);
  if (inN && (inN[1] || inN[2] || inN[3])) return { resetAt: now + ((Number(inN[1] || 0) * 24 + Number(inN[2] || 0)) * 60 + Number(inN[3] || 0)) * 60_000 };
  // Clock time like "resets 3pm", "resets at 4:10 PM", "until 10:26 pm".
  const clock = error.match(/\b(?:resets?(?:\s+at)?|until|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (clock) {
    let h = Number(clock[1]) % 12;
    const min = Number(clock[2] || 0);
    if (clock[3].toLowerCase() === 'pm') h += 12;
    const d = new Date(now);
    d.setHours(h, min, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return { resetAt: d.getTime() };
  }
  return {};
}

/**
 * Reads an agent's error as "this model can't be used": Claude Code's "model … not found" or "may not exist or you
 * may not have access", Codex's "model is not supported when using Codex with a ChatGPT account", and the like.
 * Matched loosely; a miss only means the turn's error shows as it is.
 */
export function modelRefused(error: string): boolean {
  if (planLimit(error)) return false;
  return /\bmodel\b[^\n]{0,160}?\b(not supported|isn't supported|is not available|isn't available|not available|does not exist|doesn't exist|may not exist|not found|no access|not have access|not allowed|unsupported|invalid)\b/i.test(error)
    || /\b(unsupported|unknown|invalid) model\b/i.test(error);
}

/** The first sentence of a reply as plain text, for a card: no code blocks, backticks, bold or list marks. */
export function plainSummary(text: string): string {
  const plain = text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*|__|~~/g, '')
    .replace(/^\s*(#+|[-*+]|\d+\.)\s+/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const first = plain.split(/(?<=[.!?])\s/)[0] || plain;
  return first.length > 200 ? first.slice(0, 199).trimEnd() + '…' : first;
}

/** Files a task wrote in its own folder, skipping your repos (its worktrees) and hidden files. Newest first, at most 20. */
function writtenFiles(t: Task): { path: string; size: number }[] {
  const repos = new Set(t.worktrees.map((w) => path.resolve(w.path)));
  const out: { path: string; size: number; at: number }[] = [];
  const walk = (dir: string, depth: number) => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of names) {
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const abs = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (!repos.has(path.resolve(abs)) && depth < 3) walk(abs, depth + 1);
      } else if (d.isFile() && out.length < 200) {
        try {
          const st = fs.statSync(abs);
          // Always with forward slashes, as the window and the iPhone split them (Windows reads them back fine).
          out.push({ path: path.relative(t.dir, abs).split(path.sep).join('/'), size: st.size, at: st.mtimeMs });
        } catch {}
      }
    }
  };
  walk(t.dir, 0);
  return out.sort((a, b) => b.at - a.at).slice(0, 20).map(({ path, size }) => ({ path, size }));
}

function inside(dir: string, file: string): boolean {
  if (!file) return false;
  const abs = path.resolve(dir, file);
  let real = abs;
  // Resolve symlinks on the nearest existing parent, so a link cannot point outside.
  let cur = abs;
  while (!fs.existsSync(cur) && path.dirname(cur) !== cur) cur = path.dirname(cur);
  try {
    real = path.join(realPath(cur), path.relative(cur, abs));
  } catch {}
  const root = fs.existsSync(dir) ? realPath(dir) : dir;
  return real === root || real.startsWith(root + path.sep);
}

const SKIP_SEARCH_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.nuxt', 'target', '.turbo', '.cache', 'vendor', '__pycache__', '.venv', '.surfers', '.ao']);

/** Bounded search inside allowed roots for a relative path or bare filename (e.g. `002_member_presets.sql`). */
function findFileInRoots(roots: string[], normRel: string): { file: string; displayPath: string; size: number } | null {
  const want = normRel.replace(/^\/+/, '');
  const wantSlash = '/' + want;
  let visited = 0;
  const MAX_VISITED = 4000;
  const MAX_DEPTH = 7;

  for (const root of roots) {
    const queue: { dir: string; prefix: string; depth: number }[] = [{ dir: root, prefix: '', depth: 0 }];
    while (queue.length && visited < MAX_VISITED) {
      const cur = queue.shift()!;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(cur.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (++visited > MAX_VISITED) break;
        if (e.isSymbolicLink()) continue;
        const rel = cur.prefix ? `${cur.prefix}/${e.name}` : e.name;
        const full = path.join(cur.dir, e.name);
        if (e.isDirectory()) {
          if (cur.depth < MAX_DEPTH && !SKIP_SEARCH_DIRS.has(e.name)) {
            queue.push({ dir: full, prefix: rel, depth: cur.depth + 1 });
          }
          continue;
        }
        if (e.isFile() && (rel === want || rel.endsWith(wantSlash))) {
          if (!inside(root, full)) continue;
          try {
            const st = fs.statSync(full);
            if (st.isFile()) return { file: full, displayPath: rel, size: st.size };
          } catch {}
        }
      }
    }
  }
  return null;
}


function effortLabel(id: string) {
  return EFFORTS.find((e) => e.id === id)?.label || id;
}

/** Deletes a task's branch once it is fully in the base branch, so nothing is lost. Never the branch your folder is on. */
/** Image making is hidden for now: on only when SURFERS_IMAGES=1 (its tests and e2e set it). */
export const imagesOn = () => process.env.SURFERS_IMAGES === '1';

async function deleteMergedBranchIn(repo: string, branch: string, base: string) {
  if (!branch || branch === base) return;
  const merged = await git(repo, ['merge-base', '--is-ancestor', 'refs/heads/' + branch, 'refs/heads/' + base]).then(() => true, () => false);
  if (!merged) return;
  const cur = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
  if (cur === branch) return;
  await git(repo, ['branch', '-D', branch]).catch(() => undefined);
}

/** A path with links resolved (an old data-folder path goes through the link the move left), or as is. */
function realOr(p: string): string {
  try {
    return realPath(p);
  } catch {
    return p;
  }
}

/** Where a task's copy of a repo lives: <repo>/.surfers/worktrees/<branch with / as ->, plus -2… if taken. */
function copyPath(repo: string, branch: string): string {
  const base = path.join(copyFolders(repo)[0], branch.replace(/\//g, '-'));
  let dest = base;
  for (let i = 2; fs.existsSync(dest); i++) dest = base + '-' + i;
  return dest;
}

function duration(seconds: number): string {
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's';
}

function day() {
  return new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function prLines(list: PullRequest[]): string {
  return list.map((r) => `${r.folderName} ${r.number ? '#' + r.number : ''} · ${r.title} · ${r.state} · checks ${r.checks}${r.mergeable ? ' · mergeable ' + r.mergeable : ''} · ${r.url}`).join('\n') || 'No pull requests yet.';
}

/** What an autofix turn tells the task's agent: the failing checks, their logs, and how to fix and push. */
export function autofixPrompt(pr: PullRequest, failing: PrCheck[], logs: string[], attempt: number): string {
  const label = pr.folderName + (pr.number ? ' #' + pr.number : '');
  const checks = failing.length
    ? failing
        .map((c, i) => {
          const log = (logs[i] || '').trim();
          const head = `- ${c.name}${c.summary ? ': ' + c.summary : ''}${c.url ? ` (${c.url})` : ''}`;
          return log ? `${head}\n  Log around the first error:\n\`\`\`\n${log.length > 6000 ? log.slice(-6000) : log}\n\`\`\`` : head;
        })
        .join('\n')
    : '- The host did not say which check failed. Open the pull request to see.';
  return [
    `[Autofix · try ${attempt} of ${AUTOFIX_TRIES}] CI failed on your pull request ${label}${pr.url ? ` (${pr.url})` : ''}, branch ${pr.branch || '?'}, commit ${(pr.headSha || '').slice(0, 7)}.`,
    '',
    'Failing checks:',
    checks,
    '',
    `Find what makes these checks fail and fix it in your copy of ${pr.folderName}. Run the failing check locally when you can. Then call open_pr to push the fix to the same pull request, and call finish with one plain sentence on what you fixed.`,
    "If the failure isn't caused by the code (a flaky test, a CI outage, a missing secret or permission), change nothing: say why in one plain line and call finish. Never skip, disable or loosen tests or checks just to make them pass.",
  ].join('\n');
}

function prNews(pr: PullRequest, state: PullRequest['state'], checks: PullRequest['checks']): string {
  const n = pr.folderName + (pr.number ? ' #' + pr.number : '');
  if (state === 'merged' && pr.state !== 'merged') return n + ' was merged.';
  if (state === 'closed' && pr.state !== 'closed') return n + ' was closed without merging.';
  if (checks === 'fail' && pr.checks !== 'fail') return n + ': a check is failing.';
  if (checks === 'pass' && pr.checks !== 'pass') return n + ': checks pass.';
  return '';
}

/** A group message that is only files: what it reads as in the thread. */
function filesLine(files: AttachedFile[]): string {
  return files.length === 1 ? `Sent ${files[0].name}` : `Sent ${files.length} files`;
}

/** Tells the group's coordinator which files came with your message; the bots get the files themselves. */
const FILES_NOTE_RE = /\n\n\[Files attached: [^\]]*\]$/;
function filesNote(files: AttachedFile[]): string {
  return files.length ? `\n\n[Files attached: ${files.map((f) => f.name).join(', ')}]` : '';
}

function attachedTo(files: AttachedFile[]): Pick<Message, 'attachments'> {
  return files.length ? { attachments: files.map(({ id, name, size, mime }) => ({ id, name, size, mime })) } : {};
}

/** True when every changed file is new: none of them was there when the task started, so nothing of yours was edited or deleted. */
async function onlyAdded(changed: { w: Worktree; files: ReviewFile[] }[]): Promise<boolean> {
  for (const { w, files } of changed) {
    const root = w.removed ? w.folderPath : w.path;
    const base = w.inPlace ? w.baseCommit : await forkPoint(w.path, w.baseBranch, w.baseCommit);
    for (const f of files) {
      const there = await git(root, ['cat-file', '-e', base + ':' + f.path]).then(() => true, () => false);
      if (there) return false;
    }
  }
  return true;
}

/** Copies the files a task added to your repos into its own folder, by name, so the report lists them and they outlive its copy. */
function copyOutputs(t: Task, changed: { w: Worktree; files: ReviewFile[] }[]): number {
  const used = new Set<string>();
  let n = 0;
  for (const { w, files } of changed) {
    for (const f of files) {
      const src = path.join(w.path, f.path);
      const ext = path.extname(f.path);
      const stem = path.basename(f.path, ext);
      let name = stem + ext;
      // Skip names taken in this round and the links to repo copies; a copy from an earlier finish is replaced.
      for (let i = 2; used.has(name) || isLink(path.join(t.dir, name)); i++) name = `${stem}-${i}${ext}`;
      used.add(name);
      try {
        fs.copyFileSync(src, path.join(t.dir, name));
        n++;
      } catch {}
    }
  }
  return n;
}

function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * True when the brief or the owner said not to open a pull request ("No PR", "don't open a pull request", "a PR
 * isn't needed"). The latest text that mentions one decides, so a later "now open a PR" wins.
 */
export function noPrWanted(texts: (string | undefined)[]): boolean {
  const pr = String.raw`(?:prs?|pull[ -]requests?)`;
  const mentions = new RegExp(String.raw`\b${pr}\b`, 'i');
  const verb = String.raw`(?:(?:need|want|have)\s+to\s+)?(?:(?:open|create|make|raise|file|submit|send|need)(?:ing)?\s+)?(?:an?\s+|any\s+|the\s+)?`;
  const no = new RegExp(
    String.raw`\b(?:no|don[’']?t|do not|never|without|skip)\s+${verb}${pr}\b|\bno need (?:for|to open) (?:an?\s+)?${pr}\b|\b${pr}\s+(?:is\s+|are\s+)?(?:not needed|isn[’']?t needed|not required|unnecessary)`,
    'i',
  );
  for (let i = texts.length - 1; i >= 0; i--) {
    const text = texts[i] || '';
    if (mentions.test(text)) return no.test(text);
  }
  return false;
}

/** A task's changes: only what it did since it left its base branch. */
async function changedFiles(w: Worktree): Promise<ReviewFile[]> {
  if (w.inPlace) return workingChanges(w.path, w.baseCommit);
  if (w.removed) {
    const branch = w.branch || '';
    return changedSince(w.folderPath, await forkPoint(w.folderPath, w.baseBranch, w.baseCommit, branch), branch);
  }
  return changedSince(w.path, await forkPoint(w.path, w.baseBranch, w.baseCommit));
}

/** The prIgnore keys that untracking a pull request adds: its number and its branch. */
export function prIgnoreKeys(pr: Pick<PullRequest, 'projectId' | 'folderName' | 'number' | 'branch'>): string[] {
  return [...(pr.number !== undefined ? [`${pr.projectId}:${pr.folderName}#${pr.number}`] : []), ...(pr.branch ? [`${pr.projectId}:${pr.folderName}@${pr.branch}`] : [])];
}

/** Commits what a task left uncommitted in its copy. Never in your own folder, and not in a removed copy. */
/** Clears what is left of an earlier copy at this path (a folder without its .git), so a new copy can go there. */
function clearLeftover(dir: string) {
  if (!fs.existsSync(dir) || ownsGit(dir)) return;
  try {
    fs.rmSync(dir, RM_TREE);
  } catch {
    // Still held by a program: making the copy says so in its own words.
  }
}

async function saveWork(w: Worktree, title: string, who: () => Promise<CommitPerson>): Promise<boolean> {
  if (w.inPlace || w.removed || w.merged) return false;
  // A folder left behind without its .git isn't the copy any more: a commit there would land in your own repo.
  if (!ownsGit(w.path)) return false;
  return commitAll(w.path, title, who).catch(() => false);
}

/** A Fixed and left list as sent by the agent: trimmed, no empty lines, at most 12 items of 160 characters. */
export function cleanChecklist(items: unknown): ChecklistItem[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((x) => ({ text: String(x?.text || '').replace(/\s+/g, ' ').trim().slice(0, 160), done: x?.done === true }))
    .filter((x) => x.text)
    .slice(0, 12);
}

/** What a next step's label asks for, when the agent gave no action: merging, opening a pull request, or something else. */
export function stepAction(label: string): 'merge' | 'open_pr' | '' {
  if (/^(merge\b|squash\b)/i.test(label)) return 'merge';
  if (/\b(open|make|create|raise)\b.*\b(pull request|pr)\b/i.test(label)) return 'open_pr';
  return '';
}

/** The label names a pull request ("PR #1", "pull request #1", "#1") that is merged or closed already. */
export function namesGonePr(label: string, prs: Pick<PullRequest, 'number' | 'state'>[]): boolean {
  for (const m of label.matchAll(/(?:\bPRs?\s*|\bpull requests?\s*|^|\s)#(\d+)\b/gi)) {
    const n = Number(m[1]);
    if (prs.some((r) => r.number === n && (r.state === 'merged' || r.state === 'closed'))) return true;
  }
  return false;
}
