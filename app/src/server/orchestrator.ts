import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { AccessKind, AppSent, JobReport, CardSent, CrewNews, DiffText, DiffTexts, HostFile, PrDetails, RepoChanges, TaskChanges, Group, RoutineGithubEvent, Thread, AgentBlock, AgentId, AgentModel, BackgroundJob, CopySettingsView, CopyView, DataMutation, DataStoreSnapshot, Effort, Folder, Message, ModelStamp, NextStep, Note, QueuedPrompt, RunHealth, SortedFile, HeldHandoff, Project, PullRequest, ReviewFile, CommitAsView, CommitPerson, ReviewView, Task, Question, Run, Worktree } from '../shared/types.js';
import { RoutineManager } from './routines.js';
import { QueueManager, sentAs, shownText, type SendOpts } from './queue-manager.js';
import { JOB_TAIL_CHARS, JOB_TAIL_LINES, isSaid, jobLine, jobTime, saidBy, steers } from '../shared/app-sent.js';
import { GroupOrchestrator } from './group-orchestrator.js';
import { SkillLibrary } from './skills.js';
import { DataStores, type MutateOutcome } from './data-store.js';
import { isAvatarAccessoryId, isAvatarId, suggestAvatar } from '../shared/avatars.js';
import { answersFrom, cleanDraft, formShape, messageFor, normalizeSpec, questionsOf } from './forms.js';
import { ALL_EFFORTS, isOpencodeAgent, COMMAND_MODES, DEFAULT_COMMANDS, STATUS_LABEL, type CommandMode, AGENTS, defaultModel, isAgent, isClaudeId, modelName, pickEffort, pickModel, resetLabel, stillOffered, AGENT_IDS, findModel } from '../shared/types.js';
import { clip } from '../shared/format.js';
import type { MainAgents } from './agents.js';
import { type DirtyHint, HttpError, Store, capChanged, newId } from './store.js';
import type { Engine, Permission, PreCheck, ToolSpec, TurnRequest, TurnResult } from './engine.js';
import type { Recorder } from './recorder.js';
import type { PlanUsageWatch } from './plan-usage.js';
import { isSignInError, signInLine } from './sign-in-errors.js';
import { isTooOldError } from '../shared/updates.js';
import type { UpdateCenter } from './updates.js';
import { checkCommand, riskOf, scratchOnly, shellCommand, type TaskPaths } from './safe-commands.js';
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
import { isWin, linkDir, realPath, unlinkDir, winSpellings, MAC, clearTemp, agentGitEnv, shellNote } from './platform.js';
import { ownsGit, addWorktree, addWorktreeFrom, addWorktreeOn, isAncestor, behindBase, branchExists, changedFiles as changedSince, changedNames, commitAll, copyFolders, describeFolder, ensureExcluded, folderMB, folderState, git, headBranch, listWorktrees, mergeBaseIn, mergeInto, prForkPoint, removeWorktree, snapshot, uncommittedTop, cleanUnpushedMessages, codeState, filesSince, type CodeState } from './git.js';
import { LiveChats } from './live-chats.js';
import { commandLabel, runsEverything } from './long-commands.js';
import { asBranchType, BRANCH_TYPES, branchesMadeBy, branchRuleMessage, guessType, pickBranch, validBranch } from './branches.js';
import { cloneKeptInstall, cloneMatchingDirs, cloneNodeModules, copyInto, guessSetup, ignoredEnvFiles, keepInstall, keptRoot, runSetup, tidyKept } from './worktree-setup.js';
import { compareUrl, GitHub, hostFor, type HostApi, type MergeMethod } from './hosts.js';
import { type GhRun, ghFetch, ghPooledFetch, ghToken, isRealGh } from './gh-cli.js';
import { cleanCommitAs, clearGitPersonCache, commitBrief, commitEnv, gitPerson, type GitHubMe, pushRefusedForEmail, resolveCommitAs } from './commit-as.js';
import { maybeReaction, oneEmoji } from '../shared/reactions.js';
import { REACT_NEWS, REACT_RULE } from './react-words.js';
import { accountNews, accountPlace, accountRules, accountStep } from './accounts.js';
import { Reactions, TurnReaction, type ReactChat } from './reactions.js';
import { noteRefusal, noteRefusals, silentTurnLine, silentTurnPrompt } from './silent-turn.js';
import { NO_OPTIONS, NO_OPTIONS_CARD, NO_OPTIONS_PROMPT, RUN_IN_BACKGROUND, midTurnPrompt, ownerStopped, owedNotice, owedPrompt, answerReminder, whileRunning, type RunningNow, crewAnswerSystem, crewRules, groupTaskRules, handoffMessage, leadSystem, plainTaskRules, taskModelChoices, taskSystem, type TaskAgentChoice } from './prompts.js';
import { membersOf, threadTitle } from '../shared/groups.js';
import { type ModelPick, type ModelSource } from '../shared/model-words.js';
import { addUse, compactEnv, turnUse } from './token-use.js';
import { UsageLedger } from './usage-ledger.js';
import { RunTracker, newRun } from './runs.js';
import { ownToolName } from './tools-server.js';
import { Attachments, attachmentNote, type AttachedFile } from './attachments.js';
import { MemoryLibrary, noteKey, SECRET_NOTE, unsavedLine, type UnsavedNote } from './memory.js';
import { quietOldLines } from './quiet-lines.js';
import { prLineOf, prSays } from '../shared/pr-line.js';
import { entriesOf, MemoryLog } from './memory-log.js';
import { applyTidy, dueTidy, TIDY_EVERY, TIDY_RETRY, TIDY_SYSTEM, tidyPrompt, tidyTool } from './memory-tidy.js';
import { looksSecret } from './looks-secret.js';
import { cleanPath, titleFromPath } from '../shared/memory.js';
import { SHARED_MEMORY } from '../shared/types.js';
import { asksNothing, chooseQuestion, replyLine, replyText, waitsForPick } from '../shared/reply-text.js';
import { consumeRestartIntent } from './daemon.js';
import { canBeNote, makesNotes } from '../shared/progress.js';
import { shimmerTitle } from '../shared/task-meta.js';
import { Telling } from './telling.js';
import { SAY_RULE, sayNews } from './say-words.js';
import { TOOLS_SERVER } from './tools-server.js';
import { FIRST_RULE, GO_FIRST_NEWS, GoFirst, OFFER_RULE, lookOn, lookSystem, offerNote, saysYes, wroteFirstNote } from './go-first.js';
import { prOfTask } from '../shared/pr-status.js';
import { cutNext, mendsPr, pickIdea, sameStep, shipSteps, stepAction } from '../shared/next-steps.js';
import { PAUSED_LINE } from '../shared/task-meta.js';
import { cleanCommitMessage, fallbackPrBody, prBody, prTextGap, prTextOf, stripAttribution, type PrText } from '../shared/pr-text.js';
import { orderByIds, sideIds } from '../shared/order.js';
import { PrWorkspace } from './pr-workspace.js';
import { PrCards } from './pr-cards.js';
import { HostHints, IN_FLIGHT, dueAt, nextDelay, pool } from './pr-poll.js';
import type { PrNudge } from './relay-crypto.js';
import { artifactMime, artifactTool, type ArtifactInput } from './artifacts.js';
import { appOwner, botApps, groupApps, isApp } from '../shared/apps.js';
import type { DataScope } from './data-store.js';
import { askedBy, botThreads, quietTurn, threadBrief } from '../shared/bot-threads.js';
import { chatShape, lastSaid, runSaid, stripBlocks } from '../shared/crew-chat.js';
import { chatSeesTasks } from '../shared/unread.js';
import { REPLY_ROLES } from '../shared/task-sections.js';
import type { ImageSize } from './openai.js';
import type { ImageMakers } from './image-makers.js';
import { SKIP_STEP, TRY_AGAIN, Workflows, advance, liveStep, prWords, stepLabel, stepTools, workflowDone, workflowRules, type PrOutcome } from './workflows.js';
import { logOpen, shellOpens } from './open-log.js';
import { LiveTexts, NO_LIVE, type LiveText } from './live-text.js';
import { PageWriting, type PageOut } from './page-writing.js';
import { EGO_OFF, egoCalls, egoSkill } from './ego-tools.js';
import { misnamedSpaces, spacePrefix } from './ego-watch.js';
import { outside } from './outside.js';
import { agyTrusts, folderPrograms, namesPrograms, programsQuestion, programsRule, samePlace, type FolderPrograms } from './folder-programs.js';
import { withoutOutside } from '../shared/outside.js';
import {
  attachedTo,
  autofixPrompt,
  changedFiles,
  cleanChecklist,
  clearLeftover,
  copyOutputs,
  copyPath,
  day,
  deleteMergedBranchIn,
  effortLabel,
  findFileInRoots,
  imagesOn,
  inside,
  isLink,
  isTransientError,
  modelRefused,
  namesGonePr,
  noPrWanted,
  onlyAdded,
  plainSummary,
  planLimit,
  prIgnoreKeys,
  prLines,
  prNews,
  realOr,
  saveWork,
  writtenFiles,
} from './orchestrator-helpers.js';
export { autofixPrompt, cleanChecklist, imagesOn, isTransientError, modelRefused, namesGonePr, noPrWanted, plainSummary, planLimit, prIgnoreKeys };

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
/** The step that closes a task kept Ready with nothing to merge (files it made, or changes still coming). */
/** How a task was before you wrote to it after it finished: a question alone puts it back (backToReady). */
type AskedAfter = { status: 'ready' | 'done'; line: string; settled?: Task['settled']; reopenedAt?: number };
const MARK_DONE = (files: boolean): NextStep => ({ label: 'Mark it done', line: files ? 'Closes the task. Your files stay.' : 'Closes the task.' });
/** The owner's message says the task is done: the Mark it done step, or the same in a few words. */
export const saysDone = (s: string) => /^(mark (it|this|the task) (as )?(done|resolved)|mark (as )?(done|resolved)|close (it|this|the task)|resolve (it|this))[.!]*$/i.test(s.replace(/\s+/g, ' ').trim());
/** What an asked bot may use while it answers another bot (ask_crew): reading only. */
const CREW_READ_TOOLS = ['Read', 'Glob', 'Grep', 'LS'];
/** How many questions one chat or task may put to the crew in CREW_ASK_WINDOW, so bots don't go round in circles. */
const CREW_ASK_LIMIT = 6;
const CREW_ASK_WINDOW = 30 * 60_000;
/** For a tool of an app only tasks use, or one that came with the AI's own account (Grok's Gmail, say), which Surfers has no rules for. */
const NOT_HERE = "This chat can't use that app. Go on without it. If the work really needs it, start a task for it, or ask for the app with ask_access.";
/** What a bot's quiet look may use (go-first.ts): reading, and the app's own tools that only read. */
const LOOK_READS = ['Read', 'Glob', 'Grep', 'LS', 'WebSearch', 'WebFetch'];
const LOOK_TOOLS = ['read_memory', 'search_memory', 'data_read', 'list_tasks', 'list_prs', 'list_routines'];
const READ_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'TodoWrite', 'Task', 'Agent', 'LS'];
const WRITE_TOOLS = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'];
/** Steps that only look. Any other may have changed the code (each AI has its own names for that): then git says. */
const ONLY_LOOKS = /^(Read|Grep|Glob|LS|Web\w*|Todo\w*|Task\w*|ToolSearch|mcp__.*|read_\w+|list_\w+|grep\w*|web_\w+|search_(?!replace)\w+)$/;
/** Whose background jobs these are, and what they may do. */
interface JobOwner {
  projectId: string;
  /** Empty for a crew member's own chat. */
  taskId: string;
  dir: string;
  logDir: string;
  env?: Record<string, string>;
  roots(): string[];
  allow(command: string): Promise<Permission>;
}
const ALLOW_FOR_TASK = 'Allow for this task';
/** Added to a task's [updates] line when the crew's chat already told the owner (Orchestrator.crewNews). */
const TOLD = ' The chat\'s updates card already shows the owner this; the detail is in the task, so don\'t repeat it unless they ask.';
/** A task\'s news as the lead hears it: one line, never a whole summary (owner, 2026-12-21: the lead carries high-level information only). */
/** A note a task leaves when it finishes. */
type FinishNote = { text: string; path?: string; summary?: string; replaces?: string };

const brief = (text: string | undefined, max = 240): string => {
  const line = replyText(text || '');
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line;
};
/** Marker resolved into a permission waiter when the owner types a reply instead of clicking Allow/Deny. */
const OWNER_REPLY_PREFIX = '__ao_owner_reply__:';
/** What a question's call gets back when nobody takes its answer any more (dropWaiter). Not Allow, so an OK reads as no. */
const NO_ANSWER = 'No answer came.';

type Waiter = { questionId: string; resolve: (answer: string) => void };
/** A lead turn for a request a task passed on (hand_to_lead): the task, and what the lead did so far. */
type HandoffTurn = { task: Task; started: Task[]; sentBack: boolean; replied: boolean };

/** "After this" of yours waits for running jobs too. What was set for a time only waits for the turn. */
const waitsForJobs = (o?: SendOpts): true | undefined => (o?.mode === 'after' && !o.scheduled && !o.app ? true : undefined);

/** Where show_artifact puts its card: the chat (a lead or a task), and the group an App made there belongs to. */
type ArtifactWhere = { projectId: string; taskId?: string; groupId?: string };

export class Orchestrator {
  private prWork: PrWorkspace;
  readonly prCards: PrCards;
  private queues: QueueManager;
  /** Bots that write to you first, rarely (go-first.ts). */
  private goFirst = new GoFirst({
    projects: () => this.data.projects,
    changed: () => this.store.changed(),
    ready: (p) => this.mayLook(p),
    look: (p, prompt) => this.look(p, prompt),
    say: (p, text) => {
      const m = this.addMessage({ projectId: p.id, role: 'assistant', text, first: true, by: this.stampOf(p.agent || 'claude', p.model, p.effort) });
      this.touch(p, m.text);
    },
    run: (p, fn) => this.queue('first:' + p.id, fn),
  });
  private groups: GroupOrchestrator;
  private chains = new Map<string, Promise<unknown>>();
  /** Work started without awaiting it (a thread message finding its bots and starting their tasks), for idle(). */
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
  /** Task turns queued or running, per task. A task counts as busy from the moment its turn is queued (queueTurn). */
  private turnsLeft = new Map<string, number>();
  /** Lead turns queued or running, per project. */
  private leadTurnsLeft = new Map<string, number>();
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
  /** Crews whose last turn ended without a word and was sent back once (silent-turn.ts). */
  private silentOnce = new Set<string>();
  /** Tasks that waited on your pick or answer when you wrote: an emoji alone won't do there. */
  private waitedOnYou = new Set<string>();
  /** Tasks or leads you stopped, deleted, or interjected mid-turn, so their turn ends cleanly. */
  private halted = new Map<string, 'stopped' | 'deleted' | 'interjected'>();
  /** Per project, the lead turn running now for a request a task passed on, and what the lead did about it so far. */
  private handoffs = new Map<string, HandoffTurn>();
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
  /** Updates of the AIs' programs: turns wait while one is replaced, and work an old one refused carries on after (updates.ts). */
  updates?: Pick<UpdateCenter, 'ready' | 'turned' | 'needed'>;
  private turnsOn = new Map<AgentId, number>();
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
  /** How long a bot's quiet look may take (go-first.ts). */
  lookMs = 5 * 60_000;

  constructor(
    private store: Store,
    private engine: Engine,
    private secrets: Secrets,
    private fx: typeof fetch = fetch,
  ) {
    this.files = new Attachments(store.dir);
    this.dataStores = new DataStores(store.dir);
    this.usageLog = new UsageLedger(store.dir, store.data.messages);
    this.memory = new MemoryLibrary(() => this.store.data, () => this.store.changed(), new MemoryLog(store.dir));
    this.takeMemoryLines();
    if (quietOldLines(store.data)) store.changed();
    this.skills = new SkillLibrary(() => this.store.data, () => this.store.changed());
    this.workflows = new Workflows(store.data, () => this.store.changed());
    this.routines = new RoutineManager(store);
    this.prWork = new PrWorkspace({
      store: this.store,
      get data() { return store.data; },
      isFakeEngine: this.engine.kind === 'fake',
      hints: this.hints,
      prChecked: this.prChecked,
      host: (f, h) => this.host(f, h),
      branchOf: (t, w) => this.branchOf(t, w),
      prsOf: (t) => this.prsOf(t),
      running: (t) => this.running(t),
      addMessage: (m) => this.addMessage(m),
      schedulePrs: () => this.schedulePrs(),
      checkPrsSoon: () => this.checkPrsSoon(),
      doneBy: (t) => this.doneBy(t),
      settleBy: (t, how) => this.settleBy(t, how),
      showSteps: (t, force) => this.loosely(this.showSteps(t, force)),
      refreshPrSteps: (pr) => this.loosely(this.refreshPrSteps(pr)),
      queueTurn: (t, fn) => this.queueTurn(t, fn),
      taskTurn: (t, prompt) => this.taskTurn(t, prompt),
      waitOnOwner: (t, line) => this.waitOnOwner(t, line),
      prLine: (pr, create) => this.prLine(pr, create),
    });
    this.prCards = new PrCards({
      get data() { return store.data; },
      hints: this.hints,
      host: (f, h) => this.host(f, h),
      changed: () => this.store.changed(),
      recheck: (pr) => void this.loosely(this.checkPr(pr, true, false).then(() => this.settleReady())).catch(() => undefined),
    });
    const self = this;
    this.queues = new QueueManager({
      store: this.store,
      get data() { return store.data; },
      files: this.files,
      routines: this.routines,
      askedAfterReady: this.askedAfterReady,
      get usage() { return self.usage; },
      get isDraining() { return self.isDraining; },
      jobsOpenIn: (projectId, taskId) => self.jobsOpenIn(projectId, taskId),
      markMayHaveWaiting: () => { this.mayHaveWaiting = true; },
      addMessage: (m) => this.addMessage(m),
      touch: (p, line) => this.touch(p, line),
      waitingIn: (projectId) => this.waitingIn(projectId),
      canRun: (p) => this.canRun(p),
      release: (p) => this.release(p),
      block: (p, block) => this.block(p, block),
      offWhy: (p) => this.offWhy(p),
      queueLead: (p, fn) => this.queueLead(p, fn),
      leadTurn: (p, text, files, from, delivered) => this.leadTurn(p, text, files, from, delivered),
      queueTurn: (t, fn) => this.queueTurn(t, fn),
      reopen: (t, keepBranch) => this.reopen(t, keepBranch),
      taskTurn: (t, prompt, files, delivered) => this.taskTurn(t, prompt, files, delivered),
      halt: (key, why) => this.halt(key, why),
      running: (t) => this.running(t),
      leadRunning: (p) => this.leadRunning(p),
      sendLead: (projectId, text, attachments, opts) => this.sendLead(projectId, text, attachments, opts),
      sendTask: (taskId, text, from, attachments, opts) => this.sendTask(taskId, text, from, attachments, opts),
      startTask: (p, opts) => this.startTask(p, opts),
    });
    this.groups = new GroupOrchestrator({
      store: this.store,
      get data() { return store.data; },
      files: this.files,
      dataStores: this.dataStores,
      usageLog: this.usageLog,
      secrets: this.secrets,
      aborts: this.aborts,
      halted: this.halted,
      get agents() { return self.agents; },
      addMessage: (m) => this.addMessage(m),
      enqueuePrompt: (item) => this.enqueuePrompt(item),
      halt: (key, why) => this.halt(key, why),
      running: (t) => this.running(t),
      loosely: (p) => this.loosely(p),
      queue: (key, fn) => this.queue(key, fn),
      removeDir: (dir) => this.removeDir(dir),
      deleteProject: (id) => this.deleteProject(id),
      modelSources: () => this.modelSources(),
      modelsFor: (a) => this.modelsFor(a),
      chooseModel: (a, m, e) => this.chooseModel(a, m, e),
      stampOf: (a, m, e) => this.stampOf(a, m, e),
      coordPick: (m, e) => this.coordPick(m, e),
      runEngine: (where, req) => this.runEngine(where, req),
      setTaskModel: (id, m, e, a) => this.setTaskModel(id, m, e, a),
      sendTask: (id, text, from, files, opts) => this.sendTask(id, text, from, files, opts),
      startTask: (p, opts) => this.startTask(p, opts),
      stopTask: (id) => this.stopTask(id),
      resolveTask: (id) => this.resolveTask(id),
    });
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
    this.addMessage({ ...where, role: 'system', text: `${was} isn't available ${a === 'custom' ? 'from your own API' : isOpencodeAgent(a) ? `on ${AGENTS[a].label}` : `on your ${AGENTS[a].label} plan`} any more, so this carries on with ${next.label}.` });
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
   * starts with the conversation so far, so it can carry on.
   */
  private recap(projectId: string, taskId: string | undefined, to: AgentId): string {
    const msgs = this.data.messages.filter((m) => m.projectId === projectId && (m.taskId || undefined) === taskId && isSaid(m) && m.text?.trim());
    const lines: string[] = [];
    let size = 0;
    for (let i = msgs.length - 1; i >= 0 && lines.length < 30; i--) {
      const m = msgs[i];
      const line = (m.role === 'assistant' ? 'Agent: ' : saidBy(m)) + m.text.trim().replace(/\s+/g, ' ').slice(0, 800);
      if (size + line.length > 12000) break;
      lines.unshift(line);
      size += line.length;
    }
    if (!lines.length) return '';
    return `[You are taking over this conversation from another agent; you are now ${AGENTS[to].label}. The conversation so far, oldest first:]\n${lines.join('\n')}\n[End of the conversation so far. Continue from here.]\n\n`;
  }

  /** Which AI and model run a turn, for the replies it writes. */
  private stampOf(agent: AgentId, model: string, effort?: Effort): ModelStamp {
    return { agent, model, ...(effort ? { effort } : {}), label: this.agents?.labelOf(agent, model || '') || modelName(agent, model || '', this.modelsFor(agent)) };
  }

  /**
   * What a task's first turn on another AI starts with: the new AI can't open the old one's session. The short
   * handover is the brief, the last summary, the Fixed and left list, the files it changed and the recent messages;
   * 'full' (t.handover) is the whole conversation instead of the recent part, which costs more on every later turn.
   */
  private async handover(t: Task, to: AgentId): Promise<string> {
    const full = t.handover === 'full';
    const msgs = this.data.messages.filter((m) => m.taskId === t.id && isSaid(m) && m.text?.trim());
    const lines: string[] = [];
    let size = 0;
    for (let i = msgs.length - 1; i >= 0 && (full || lines.length < 30); i--) {
      const m = msgs[i];
      const text = m.text.trim();
      const line = (m.role === 'assistant' ? 'Agent: ' : saidBy(m)) + (full ? text : text.replace(/\s+/g, ' ').slice(0, 800));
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
      `[You are taking over this task from another agent; you are now ${AGENTS[to].label}. Its earlier session can't be opened, so this is the handover:]\n` +
      `Brief: ${withoutOutside(t.brief).replace(/\s+/g, ' ').slice(0, 3000)}\n` +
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
    const msgs = this.data.messages.filter((m) => m.taskId === t.id && isSaid(m) && m.text?.trim());
    const lines: string[] = [];
    let size = 0;
    for (let i = msgs.length - 1; i >= 0 && lines.length < 20; i--) {
      const line = (msgs[i].role === 'assistant' ? 'You: ' : saidBy(msgs[i])) + msgs[i].text.trim().replace(/\s+/g, ' ').slice(0, 500);
      if (size + line.length > 6000) break;
      lines.unshift(line);
      size += line.length;
    }
    const list = (t.checklist || []).map((x) => `- [${x.done ? 'x' : ' '}] ${x.text}`).join('\n');
    return (
      `[Your earlier session on this task couldn't be opened, so this is a new one. What happened before, shortened:]\n` +
      `Brief: ${withoutOutside(t.brief).replace(/\s+/g, ' ').slice(0, 1500)}\n` +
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
      // Nothing ran: it only waits to answer you (a pull request's checks, a scheduled prompt), and that goes on.
      if (!lostAsk && !cut.tasks.includes(t.id) && this.reactions.waitsIn(t.id) && this.reactions.waitsIn(t.id)!.what !== 'job') continue;
      // Its background jobs ended with the app, whatever they were doing: their results are gone.
      const lost = (this.store.lostJobs || []).filter((j) => j.taskId === t.id);
      for (const j of lost) (t.notices ||= []).push(`The app was closed while "${j.label}" (\`${j.command.slice(0, 300)}\`) ran, so it was cut off with no result. Run it again if you still need it.`);
      this.setQuestion(t, {
        kind: 'error',
        text: lostAsk
          ? 'The app was closed while this task waited for your OK, so it stopped. Continue to pick up where it left off.'
          : lost.length
          ? `The app was closed while this task was working, so ${lost.length === 1 ? lost[0].label : `${lost.length} background jobs`} was cut off. Continue to run it again.`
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
    // Written while an agent worked, and never answered: its next turn hears of it.
    for (const m of this.data.messages) {
      if (!m.midTurn) continue;
      delete m.midTurn;
      const t = this.data.tasks.find((x) => x.id === m.taskId);
      if (t) (t.notices ||= []).push(owedNotice(m.text));
      else if (!m.taskId) this.data.projects.find((x) => x.id === m.projectId)?.pending.push(owedNotice(m.text));
    }
    // Queued follow-ups left over from a previous launch stay visible in the tray, paused until you resume or send them.
    this.queues.pauseLeftovers();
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
  /** Opens a page that is drawn while it is written (set by main.ts, FrameServer.stream). */
  streamPage: (() => PageOut) | null = null;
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
  /** What you write to agents while they work (live-chats.ts). */
  private midTurn: LiveChats = new LiveChats(() => this.store.changed());
  /** Emoji instead of a reply, and the replies promised with one (reactions.ts). */
  readonly reactions = new Reactions({
    data: () => this.data,
    changed: () => this.store.changed(),
    addMessage: (m) => this.addMessage(m),
    readMidTurn: (key) => this.midTurn.owed(key).map((o) => o.msg).filter((m) => m.midTurn === 'read' && m.role === 'user'),
    answered: (key) => this.midTurn.answered(key),
    busy: (c) => this.reactBusy(c),
    wake: (c, prompt) => this.reactWake(c, prompt),
  });
  /** The code each running job of a task started on, per copy. */
  private jobCode = new Map<string, { path: string; code: Promise<CodeState> }[]>();
  /** When a task's agent last did something that can change files. */
  private editedAt = new Map<string, number>();
  /** Jobs that have ended and whose report isn't with the agent yet, per task. */
  private reporting = new Map<string, number>();
  /** Whole test runs Claude was asked to start in the background, per task: the same command again goes through. */
  private sentAside = new Map<string, Set<string>>();
  /** Check-ins on Claude's own background work a task left running when its turn ended (bg-checkins.ts). */
  readonly checkIns = new CheckIns((id, n, labels) => this.checkInDue(id, n, labels), Number(process.env.AO_CHECK_IN_MS) || undefined);
  /** Claude's own background work started in each task's current turn, by label. */
  private nativeBg = new Map<string, string[]>();
  readonly workflows: Workflows;
  readonly routines: RoutineManager;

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
        this.reactions.check();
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
  activeWork(): { count: number; tasks: string[]; leads: string[]; jobs: number; asks: string[] } {
    const tasks = this.data.tasks.filter((t) => t.busy && t.status === 'working').map((t) => t.id);
    const leads = this.data.projects.filter((p) => p.leadBusy).map((p) => p.id);
    const jobs = this.jobs.list().filter((j) => j.status === 'running').length;
    // A group's message being handed out: cut off, nobody would answer it.
    const routing = [...this.aborts.keys()].filter((k) => k.startsWith('coord:')).length;
    // Waiting for your OK to run a command. Not work to wait for, but the turn behind it ends with a restart.
    const asks = this.data.tasks.filter((t) => t.question?.kind === 'permission' && this.waiters.has(t.id)).map((t) => t.id);
    return { count: tasks.length + leads.length + jobs + routing, tasks, leads, jobs, asks };
  }

  /** Turns running on one AI's program now, of any kind (a chat, a task, a thread, a crew question). */
  turnsOf(agent: AgentId): number {
    return this.turnsOn.get(agent) || 0;
  }

  /** The AI's program was too old and is updated now: what stopped on it goes on by itself. */
  programUpdated(agent: AgentId) {
    for (const t of this.data.tasks) if (t.question?.update === agent) this.answer(t.id, t.question.id, 'Retry');
    for (const m of this.data.messages.filter((x) => !x.taskId && x.blocked?.update && x.blocked.agent === agent)) this.retryWaiting(m.projectId);
  }

  /** Did this turn fail because the AI's program is too old, with an update Surfers can install? The words for its card. */
  private async tooOld(agent: AgentId, error: string | undefined): Promise<string | undefined> {
    if (!isTooOldError(error) || !(await this.updates?.needed(agent).catch(() => false))) return undefined;
    return `${AGENTS[agent].program} needs an update. This carries on by itself after it.`;
  }

  /**
   * After a planned restart (forced daemon swap or in-app update), automatically resumes tasks and leads
   * that were actively working when the restart happened, instead of leaving them on the Continue card.
   * A task that waited for your OK to run a command asks again; a question in words is still there to answer.
   */
  autoResumePlanned(): number {
    const intent = consumeRestartIntent(this.store.dir);
    if (!intent) return 0;
    const taskIds = new Set(intent.tasks);
    const leadIds = new Set(intent.leads);
    let resumed = 0;
    for (const t of this.data.tasks) {
      if (!taskIds.has(t.id)) continue;
      if (t.question?.kind !== 'error' || !t.question.text.startsWith('The app was closed while this task ')) continue;
      const asked = t.question.text.includes('waited for your OK');
      t.question = undefined;
      t.status = 'working';
      t.line = 'Continuing after update…';
      t.updatedAt = Date.now();
      for (const q of this.data.queued || []) {
        if (q.kind === 'next' && q.paused && q.projectId === t.projectId && q.taskId === t.id) q.paused = false;
      }
      this.queueTurn(t, () => this.taskTurn(t, asked ? 'Surfers restarted to apply an update while a command of yours waited for the owner’s OK, so it did not run. Continue where you left off: run it again if you still need it, and the owner is asked again.' : 'Surfers restarted to apply an update while you were working. Continue where you left off.'));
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

  /** Keeps a promise nobody awaits in loose until it settles, so idle() waits for it (and the turns it queues). A task's
   * copies going after a merge count too: a test that deleted its folder meanwhile met git still writing there. */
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
      if (c === MY_BROWSER_KEY && !this.data.settings?.myBrowser) throw new HttpError(400, 'Turn on My browser in Settings, Computers first');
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

  sendLead(projectId: string, text: string, attachments?: unknown, opts?: SendOpts): void {
    const p = this.store.project(projectId);
    const files = this.files.resolve(p.id, attachments);
    if (!text.trim() && !files.length) throw new HttpError(400, 'Type a message first');
    if (this.seenIdempotencyKey(opts?.idempotencyKey)) return;
    // Direct messages always surface the crew member in the active-chats sidebar.
    if (p.hiddenFromSidebar) delete p.hiddenFromSidebar;
    if (p.leadBusy && opts?.mode !== 'after' && this.takesMidTurn(p.agent)) {
      this.sayLive('lead:' + p.id, { projectId: p.id }, text, files, opts);
      this.touch(p, text || files.map((f) => f.name).join(', '));
      return;
    }
    const afterJobs = waitsForJobs(opts);
    if (this.leadRunning(p) || (afterJobs && this.jobsOpenIn(p.id))) {
      if (opts?.mode === 'interrupt') {
        this.interjectLead(p, text, files, opts.idempotencyKey, opts);
        return;
      }
      this.enqueuePrompt({ projectId: p.id, text, ...attachedTo(files), kind: 'next', ...(afterJobs ? { afterJobs } : {}), ...(opts?.app ? { app: opts.app } : {}), ...(opts?.scheduled ? { scheduled: opts.scheduled } : {}), ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}) });
      return;
    }
    const msg = this.addMessage({ projectId, ...sentAs(text, opts || {}), delivery: 'queued', ...attachedTo(files), ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}) });
    this.touch(p, text || files.map((f) => f.name).join(', '));
    this.queueLead(p, async () => {
      // Messages already waiting go first, together with this one, once the project's AI can take them.
      // Its AI is out of plan usage right now: the message waits for the reset, as after a limit error.
      const until = this.usage?.limited(p.agent || 'claude');
      if (until && !this.waitingIn(p.id).length) {
        msg.waiting = true;
        this.mayHaveWaiting = true;
        return this.block(p, { agent: p.agent || 'claude', why: 'limit', resetAt: until });
      }
      if (this.waitingIn(p.id).length || !(await this.canRun(p))) {
        msg.waiting = true;
        this.mayHaveWaiting = true;
        this.store.changed();
        if (await this.canRun(p)) return this.release(p);
        return this.block(p, { agent: p.agent || 'claude', why: this.offWhy(p) });
      }
      await this.leadTurn(p, text + attachmentNote(files) + whileRunning(this.runningNow(p.id)), files, undefined, [msg]);
    });
  }

  // ---------- writing to an agent while it works ----------

  /** This AI's running turn takes messages. The others get them with their next turn. */
  private takesMidTurn(agent: AgentId | undefined): boolean {
    return !!this.engine.takesMidTurn?.(agent || 'claude');
  }

  private sayLive(key: string, where: { projectId: string; taskId?: string }, text: string, files: AttachedFile[], opts?: SendOpts, shown = shownText(text, opts?.app)) {
    const msg = this.addMessage({ ...where, ...sentAs(shown, opts || {}), delivery: 'read', ...attachedTo(files), ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}) });
    const words = text + attachmentNote(files);
    this.midTurn.say(key, { msg, text: words, files }, () => midTurnPrompt(words, this.runningNow(where.projectId, where.taskId), !!opts?.app, !opts?.app && this.tellsOwner(key)));
  }

  /** Claude's words between two steps can come back as thinking (engine.ts), so it gets a tool to answer you with. */
  private tellsOwner(key: string): boolean {
    const [kind, id] = key.split(':');
    const chat = kind === 'task' ? this.data.tasks.find((t) => t.id === id) : this.data.projects.find((p) => p.id === id);
    return (chat?.agent || 'claude') === 'claude';
  }

  private tellOwnerTools(key: string, notes: Telling): ToolSpec[] {
    if (!this.tellsOwner(key)) return [];
    return [
      {
        name: 'tell_owner',
        atHand: true,
        description: 'Answer something the owner wrote while you work. They see the text in the chat at once, exactly as you write it, and your turn goes on. Only for that: everything else you say is normal text.',
        shape: { text: z.string().describe('One or two short, plain sentences') },
        run: async (a) => {
          const text = String(a.text || '').trim();
          if (!text) return 'Write what the owner should see.';
          notes.reply(text);
          this.midTurn.answered(key);
          return 'The owner sees it. Carry on with your work, and don’t say it again.';
        },
      },
    ];
  }

  private runningNow(projectId: string, taskId?: string): RunningNow[] {
    const list = taskId ? this.jobs.list(taskId) : this.jobs.ofChat(projectId);
    return list.filter((j) => j.status === 'running').map((j) => ({ id: j.id, label: j.label, ran: jobTime(Date.now() - j.startedAt) }));
  }

  /** What a chat's own turn tells the app about messages you sent it, and about commands that moved aside for them. */
  private liveHooks(key: string, where: { projectId: string; taskId?: string }, cwd: string): Pick<TurnRequest, 'onLive' | 'onHeard' | 'onMoved' | 'onMovedEnd'> {
    const ids = new Map<string, string>();
    return {
      onLive: (live) => this.midTurn.set(key, live),
      onHeard: (id) => this.midTurn.heard(key, id),
      onMoved: (c) => {
        const job = this.jobs.adopt({ projectId: where.projectId, taskId: where.taskId || '', label: commandLabel(c.command), command: c.command, cwd, startedAt: c.startedAt, stop: c.stop });
        ids.set(c.id, job.id);
        this.stampCode(job);
      },
      onMovedEnd: (id, e) => {
        const job = ids.get(id);
        if (job) this.jobs.settle(job, e);
      },
    };
  }

  /** A turn that failed or was stopped leaves messages unanswered: its agent hears of them with its next turn. */
  private owedLater(key: string, notices: string[]): void {
    for (const o of this.midTurn.end(key)) notices.push(owedNotice(o.text));
  }

  // ---------- messages waiting for an AI ----------

  /** False once a pass confirms no project has waiting messages or held handoffs; avoids O(P*M) scans every 3s while idle. */
  private mayHaveWaiting = true;
  /** Cached realPath() lookups for touchesYourFolder so every Bash call doesn't hit fs.realpathSync repeatedly. */
  private realPathCache = new Map<string, string>();

  /** Your lead-chat messages kept because the project's AI couldn't take them yet, oldest first. */
  private waitingIn(projectId: string): Message[] {
    if (!this.mayHaveWaiting) return [];
    return this.data.messages.filter((m) => m.projectId === projectId && !m.taskId && (m.role === 'user' || m.app) && m.waiting);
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
    this.mayHaveWaiting = true;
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
    if (!this.mayHaveWaiting) return;
    // Build waiting projects in one O(M) pass instead of O(P*M) per-project filters every 3 seconds.
    const waitingByProject = new Set<string>();
    for (const m of this.data.messages) {
      if (m.waiting && !m.taskId && (m.role === 'user' || m.app)) waitingByProject.add(m.projectId);
    }
    let anyWaiting = waitingByProject.size > 0;
    for (const p of this.data.projects) {
      const hasHeld = !!p.heldHandoffs?.length;
      if (hasHeld) anyWaiting = true;
      if ((!waitingByProject.has(p.id) && !hasHeld) || this.leadRunning(p)) continue;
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
    if (!anyWaiting) this.mayHaveWaiting = false;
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

  /**
   * The app's own rules for a tool call in a lead's chat. Undefined means none speaks of it. `own` is for a crew
   * member without repos, which works in the chat itself: where it starts, and the folders it may change.
   */
  private leadRule(p: Project, name: string, input: Record<string, unknown>, own?: { home: string; roots: string[] }): Permission | undefined {
    const priv = toolHit(name, input, this.leadPrivacyScope(p));
    if (priv) return { allow: false, message: privacyRefusal(priv) + (priv.kind === 'keys' ? '' : ' If the owner asked for it, start a task: it asks them first.') };
    if (own) {
      if (WRITE_TOOLS.includes(name)) {
        const file = String(input.file_path || input.notebook_path || '');
        if (!file) return { allow: false, message: 'Say which file to change.' };
        const abs = path.resolve(own.home, file);
        if (own.roots.some((r) => inside(r, abs))) return { allow: true };
        return { allow: false, message: "Only files inside this bot's writable folders can change. Start a task to ask the owner about other folders." };
      }
      if (egoSkill(name, input)) return this.egoMode(p) ? { allow: true } : { allow: false, message: EGO_OFF };
      const command = shellCommand(name, input);
      if (command !== undefined) {
        const ego = egoCalls(command);
        if (ego.uses && !this.egoMode(p)) return { allow: false, message: EGO_OFF };
        if (ego.uses) {
          const bad = misnamedSpaces(command, p.name)[0];
          if (bad) return { allow: false, message: `Name the Task Space "${bad.want}" instead of "${bad.name}": every Task Space you open starts with "${spacePrefix(p.name)}", so the owner can tell it's yours. To continue a Space you already have, use its numeric id.` };
          this.egoSeen.set(p.id, Date.now());
          if (ego.only) return { allow: true };
        }
        if (riskOf(command)) return { allow: false, message: "That command needs the owner's OK first. Start a task for it." };
        const mode = p.commands || DEFAULT_COMMANDS;
        if (mode === 'all' || checkCommand(command, p.allowCommands, mode !== 'ask').safe) return { allow: true };
        return { allow: false, message: "That command needs the owner's OK first. Start a task for it." };
      }
    }
    if (READ_TOOLS.includes(name)) return { allow: true };
    const m = this.mcp?.ruleFor(p, 'lead', name);
    if (!m) return undefined;
    if (m.rule === 'allow') return { allow: true };
    if (m.rule === 'block') return { allow: false, message: m.why! };
    return { allow: false, message: `${m.server.name}: ${m.tool} needs the owner's OK each time, and the lead cannot ask. Start a task for it.` };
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
    for (const m of delivered) m.delivery = 'read';
    p.leadBusy = true;
    p.leadStep = '';
    this.store.changed();
    const updates = p.pending.splice(0);
    const base = updates.length ? '[updates]\n' + updates.map((u) => '- ' + u).join('\n') + '\n\n' + text : text;
    const computer = await this.computerFor(p).then((c) => c && this.browserGate(p, null, c)).catch(() => null);
    const abort = new AbortController();
    this.aborts.set('lead:' + p.id, abort);
    // Its words show live in its own chat (M06). Side turns (a crew member answering another) have no live key.
    this.liveKeyOf.set(abort.signal, 'lead:' + p.id);
    // What was there before the turn, so it alone is looked at when it ends (quietIfOnlyStarted). Not by time: the last
    // turn's reply can land in the same millisecond as this one starts, and would be taken for part of it.
    const before = this.turnBaseline(p);
    const run = this.startRun({ projectId: p.id });
    const mineNow = delivered.filter((m) => m.role === 'user').at(-1);
    const react = new TurnReaction(this.reactions, { projectId: p.id }, mineNow, this.lastAsked(p, mineNow), text, !!handoff, this.stampOf(p.agent || 'claude', p.model, p.effort));
    const heard = mineNow ? this.reactions.yours({ projectId: p.id }) + this.wentFirst(p, mineNow) : '';
    const notes = this.telling(run, { projectId: p.id }, this.stampOf(p.agent || 'claude', p.model, p.effort), p.agent);
    let answer = undefined as Message | undefined;
    const agent: AgentId = p.agent || 'claude';
    const switched = !!p.leadSessionId && (p.leadSessionAgent || 'claude') !== agent;
    const by = this.stampOf(agent, p.model, p.effort);
    const choices = await this.taskChoices();
    const plain = chatShape(p) === 'plain';
    const home = this.leadHome(p);
    // Plain bots (no git repos) run directly in one session instead of hopping through start_task.
    // Writable roots are only the bot's private home (when it has no folders) or plain folders the owner marked writable.
    const plainWriteRoots = plain ? (p.folders.length ? p.folders.filter((f) => !f.isGit && f.canChange).map((f) => f.path) : [home]) : undefined;
    const readRoots = [home, ...p.folders.map((f) => f.path), this.files.dirOf(p.id)];
    // What the app turned away this turn, and why: a turn that then ends without a word is sent back with these.
    const refused: string[] = [];
    const rule = (name: string, input: Record<string, unknown>) => this.leadRule(p, name, input || {}, plain ? { home, roots: plainWriteRoots || [] } : undefined);
    const jobs: JobOwner = {
      projectId: p.id,
      taskId: '',
      dir: home,
      logDir: path.join(this.store.dir, 'projects', p.id, 'jobs'),
      roots: () => [home, ...p.folders.map((f) => f.path)],
      // A job runs under the same rules as a command in the chat.
      allow: async (command) => {
        const r = rule('Bash', { command }) || { allow: false as const, message: 'This chat can’t run commands. Start a task for that.' };
        noteRefusal(refused, 'Bash', { command }, r);
        return r;
      },
    };
    const accounts = accountRules(this.mcp, p, 'lead');
    const heardOf = accountNews(accounts, { sessionId: switched ? undefined : p.leadSessionId, accountsTold: p.accountsTold });
    const res = await this.runEngine({ projectId: p.id }, {
      role: 'lead',
      ...(plain ? { fullTools: true } : {}),
      ...(plainWriteRoots?.length ? { writeRoots: plainWriteRoots } : {}),
      agent,
      agentKey: await this.agents?.key(agent),
      prompt: (switched ? this.recap(p.id, undefined, agent) : p.leadSessionId && p.reactSession !== p.leadSessionId ? REACT_NEWS : '') + (!switched && p.leadSessionId && p.goFirstSession !== p.leadSessionId ? GO_FIRST_NEWS : '') + heardOf.news + heard + sayNews(agent) + base,
      attachments: files,
      sessionId: switched ? undefined : p.leadSessionId,
      cwd: home,
      extraDirs: [...p.folders.slice(1).map((f) => f.path), ...this.uploadsDir(p.id)],
      model: p.model,
      effort: p.effort,
      system: leadSystem(p, this.memory.prompt(p.id), this.workflows.get(p.workflow), choices) + this.skills.prompt(p.id) + this.dataStores.promptLines(p.id) + (computer ? computerRules(computer.label, plain ? 'task' : 'lead', computer) : '') + this.imageRules(p) + accounts + crewRules(p, this.data.projects) + REACT_RULE + SAY_RULE + OFFER_RULE + FIRST_RULE,
      tools: [...this.leadTools(p, choices, handoff ? undefined : delivered.filter((m) => m.role === 'user').at(-1)?.id), this.askCrewTool(p, {}), this.artifactTool(p, { projectId: p.id }, () => readRoots, plain), ...this.imageTools(p, { projectId: p.id }, [home, ...p.folders.map((f) => f.path)]), run.tool(), ...this.tellOwnerTools('lead:' + p.id, notes), ...(plain ? this.backgroundJobTools(jobs) : []), ...(computer && !computer.egoTools ? (plain ? computerTools(computer, home, readRoots) : computerTools(computer, home, readRoots).filter((x) => LEAD_COMPUTER_TOOLS.includes(x.name))) : [])],
      disallowedTools: [],
      mcpServers: (await this.mcp?.configsFor(p, 'lead')) || {},
      apiKey: (this.data.settings?.claudeVia || 'api-key') === 'claude-code' ? undefined : await this.secrets.get('claude'),
      ...this.liveHooks('lead:' + p.id, { projectId: p.id }, home),
      mayStart: (own) => this.mayStart(p, own),
      canUseTool: noteRefusals(refused, async (name, input) => rule(name, input) || { allow: false, message: [...WRITE_TOOLS, 'Bash'].includes(name) ? 'The lead does not edit files or run commands. Start a task for that.' : NOT_HERE }),
      // With the whole tool set, the same rules also run before Claude Code's own (rulesFirst in engine.ts).
      ...(plain
        ? {
            preCheck: (name: string, input: Record<string, unknown>): PreCheck => {
              const r = rule(name, input);
              if (!r) return undefined;
              noteRefusal(refused, name, input, r);
              return r.allow ? { decision: 'allow' } : { decision: 'deny', message: r.message };
            },
          }
        : {}),
      onText: (said) => {
        const t = react.text(said);
        if (!t) return;
        const toYou = this.midTurn.said('lead:' + p.id, agent);
        answer = this.addMessage({ projectId: p.id, role: 'assistant', text: t, by, ...(handoff ? { fromTask: { id: handoff.task.id, title: handoff.task.title } } : {}) });
        if (handoff) handoff.replied = true;
        react.said(answer);
        notes.text(answer, toYou);
        // The sidebar line waits for the answer: until a step or the turn's end, this may still be a progress note.
        if (canBeNote(t)) p.lastActivity = Date.now();
        else this.touch(p, t);
        p.leadStep = '';
      },
      onStep: (s, tool) => {
        s = accountStep(this.mcp, s, tool);
        if (/(?:^|__)(start_task|message_task)$/.test(tool || '')) notes.hush();
        if (makesNotes(tool)) this.midTurn.stepped('lead:' + p.id, agent, answerReminder);
        const marked = notes.step(tool);
        if (answer?.progress) answer = undefined;
        // In plain words, for the phone's lines too; the run keeps the step as it was written.
        p.leadStep = shimmerTitle(s);
        this.keepRunLast(run);
        this.hinted(run, { projectId: p.id }, marked, () => run.step(s, tool));
      },
      onThinking: (s) => {
        this.keepRunLast(run);
        this.hinted(run, { projectId: p.id }, [], () => run.thinking(s));
      },
      onToolUse: (name) => {
        if (ownToolName(name) === 'tell_owner') notes.replies();
      },
      onTokens: (sessionId, total) => {
        const used = turnUse(p.leadSessionTokens, sessionId, total);
        run.run.tokens = addUse(run.run.tokens, used);
        p.leadTokens = addUse(p.leadTokens, used);
        this.usageLog.add(Date.now(), agent, p.id, undefined, used);
        p.leadSessionTokens = sessionId ? { ...total, sessionId } : undefined;
        const runMsgId = this.runMessages.get(run);
        this.store.changed({ projects: [p.id], ...(runMsgId ? { messages: [runMsgId] } : {}) });
      },
      onContext: (n) => (p.leadContext = n),
      onWindow: (n) => (p.leadModelWindow = n),
      signal: abort.signal,
    });
    const halted = this.halted.get('lead:' + p.id);
    this.endRun(run, halted === 'stopped' || halted === 'interjected' ? 'stopped' : res.error ? 'failed' : undefined);
    if (!halted && !res.error) this.quietIfOnlyStarted(p, before);
    if (answer && !answer.progress) this.touch(p, answer.text);
    const emoji = react.end(!halted && !res.error);
    if (emoji.reacted) this.hushRun(run, before.messages);
    this.aborts.delete('lead:' + p.id);
    if (halted || res.error) this.owedLater('lead:' + p.id, p.pending);
    else {
      const owed = this.midTurn.end('lead:' + p.id);
      if (owed.length) this.queueLead(p, () => this.leadTurn(p, owedPrompt(owed.map((o) => o.text)), owed.flatMap((o) => o.files), undefined, owed.map((o) => o.msg)));
    }
    if (res.sessionId) {
      p.leadSessionId = res.sessionId;
      p.leadSessionAgent = agent;
      p.reactSession = res.sessionId;
      p.goFirstSession = res.sessionId;
      p.accountsTold = heardOf.told;
    }
    if (mineNow && !res.error) delete p.offered;
    this.halted.delete('lead:' + p.id);
    // Its sign-in expired (or its key was refused): never a limit or a network error, and never retried by itself.
    const signIn = !!res.error && !halted && (res.signIn || isSignInError(res.error));
    if (signIn) this.agents?.signInFailed(agent);
    else if (!res.error && !halted) this.agents?.signInWorked(agent);
    const limit = res.error && !halted && !signIn ? planLimit(res.error) : null;
    this.handoffs.delete(p.id);
    if (handoff && !limit && !signIn) this.handoffDone(p, handoff);
    if (handoff && signIn && again) {
      // The request waits until you've signed in again (Try again) or run the lead on another AI.
      this.holdHandoff(p, again, { agent, why: 'signin' });
    } else if (handoff && limit && again) {
      // Out of plan usage before it could act: the request waits and goes by itself at the reset, or on another AI.
      this.holdHandoff(p, again, { agent, why: 'limit', resetAt: limit.resetAt || this.usage?.limited(agent) });
    } else if (halted === 'stopped') {
      this.pauseQueued(p.id, undefined);
      this.addMessage({ projectId: p.id, role: 'system', text: 'Stopped.' });
    } else if (halted === 'interjected') {
      // Your message is in the chat and answered next: nothing to say about it.
    } else if (signIn) {
      // Sign-in expired: your message waits, and the card offers Sign in, then Try again (never sent by itself).
      const last = [...this.data.messages].reverse().find((m) => m.projectId === p.id && !m.taskId && (m.role === 'user' || m.app));
      if (last) {
        last.waiting = true;
        last.delivery = 'queued';
      }
      this.block(p, { agent, why: 'signin' });
    } else if (limit) {
      // Out of plan usage: your message waits, and the chat offers your other AIs.
      const last = [...this.data.messages].reverse().find((m) => m.projectId === p.id && !m.taskId && (m.role === 'user' || m.app));
      if (last) {
        last.waiting = true;
        last.delivery = 'queued';
      }
      this.block(p, { agent, why: 'limit', resetAt: limit.resetAt || this.usage?.limited(agent) });
    } else if (res.error && !halted) {
      const old = await this.tooOld(agent, res.error);
      // Turn failed: keep the message so Try again or switching to another AI resends it cleanly.
      const last = [...this.data.messages].reverse().find((m) => m.projectId === p.id && !m.taskId && (m.role === 'user' || m.app));
      if (last && !handoff) {
        last.waiting = true;
        last.delivery = 'queued';
        this.block(p, { agent, why: 'error', error: old || res.error, ...(old ? { update: true } : {}) });
      } else {
        this.addMessage({ projectId: p.id, role: 'system', text: res.error });
      }
    } else if (emoji.bounce) {
      // An emoji where words were needed: sent back once, and your message is answered by that turn.
      this.queueLead(p, () => this.leadTurn(p, emoji.bounce!, [], undefined, delivered));
      this.drainLeadQueue(p);
    } else if (!halted && !handoff && !this.saidSince(p, before)) {
      // Turn ended without a word to you (an AI that stops after its tools were turned away, say). Never left
      // hanging: it is sent back once with what was refused; if it is silent again, the chat says so and offers Continue.
      if (!this.silentOnce.has(p.id)) {
        this.silentOnce.add(p.id);
        this.queueLead(p, async () => {
          if (!this.data.projects.includes(p)) return;
          await this.leadTurn(p, silentTurnPrompt(refused));
        });
      } else {
        this.silentOnce.delete(p.id);
        this.addMessage({ projectId: p.id, role: 'system', text: silentTurnLine(p.name, refused), resume: true });
      }
      this.drainLeadQueue(p);
    } else if (!halted) {
      this.silentOnce.delete(p.id);
      // Turn ended normally: drain any non-paused 'next' queued follow-ups as one combined turn.
      this.drainLeadQueue(p);
    }
    this.tellUnsaved(p);
    p.leadBusy = this.leadTurnQueued(p);
    p.leadStep = '';
    this.store.changed();
  }

  // ---------- reactions (reactions.ts) ----------

  /** Your message a task's turn answers. In a group it is the one in the thread, unless another crew member asks. */
  private reactTarget(t: Task, prompt: string, delivered: Message[]): Message | undefined {
    const mine = delivered.filter((m) => m.role === 'user').at(-1);
    if (!t.threadId) return mine;
    const first = !t.sessionId && !/^\n?.+ asks you: /m.test(prompt);
    return mine || first ? this.data.messages.filter((m) => m.threadId === t.threadId && m.role === 'user').at(-1) : undefined;
  }

  /** Whether the crew's last words before yours were options to pick from. */
  private lastAsked(p: Project, mine?: Message): boolean {
    const all = this.data.messages;
    for (let i = mine ? all.indexOf(mine) - 1 : -1; i >= 0; i--) {
      const m = all[i];
      if (m.projectId === p.id && !m.taskId && m.role === 'assistant' && !m.progress && !m.react) return chooseQuestion(m.text) !== null;
    }
    return false;
  }

  /** A turn that only reacted leaves no "Worked for …" row, unless it really did some work. */
  private hushRun(run: RunTracker, before: Set<string>) {
    if (run.run.phases.reduce((n, p) => n + p.steps.length, 0) > 3) return;
    for (const m of this.data.messages) if (m.run === run.run && !before.has(m.id)) m.quiet = true;
  }

  private reactBusy(c: ReactChat): boolean {
    const waiting = (this.data.queued || []).some((q) => q.kind === 'next' && !q.paused && q.projectId === c.projectId && (q.taskId || '') === (c.taskId || ''));
    if (c.taskId) return waiting || this.running(this.store.task(c.taskId)) || this.turnsLeft.has(c.taskId) || this.reporting.has(c.taskId);
    return waiting || this.leadRunning(this.store.project(c.projectId));
  }

  /** Has an agent write the reply it promised. */
  private reactWake(c: ReactChat, prompt: string): boolean {
    if (this.isDraining?.()) return false;
    const p = this.store.project(c.projectId);
    if (!c.taskId) {
      if (this.usage?.limited(p.agent || 'claude')) return false;
      this.queueLead(p, () => this.leadTurn(p, prompt));
      return true;
    }
    const t = this.store.task(c.taskId);
    if (this.usage?.limited(t.agent || 'claude')) return false;
    // It waits on your answer to something else: the reply comes after that. A card that only says it was cut off goes.
    if (t.question && (t.question.kind !== 'error' || t.question.signIn)) return false;
    if (t.status === 'ready') this.askedAfterReady.set(t.id, { status: 'ready', line: t.line, ...(t.settled ? { settled: t.settled, reopenedAt: t.reopenedAt } : {}) });
    t.question = undefined;
    if (t.status !== 'needs') t.status = 'working';
    // Merged or finished: its copy comes back for the reply and goes again after, as when you ask it something.
    const settled = !!t.settled;
    delete t.settled;
    this.store.changed();
    this.queueTurn(t, async () => this.taskTurn(t, (settled ? await this.reopen(t, true) : '') + prompt));
    return true;
  }

  /** You put an emoji on an agent's message, or took it off (''). It hears of it with your next message; no turn starts. */
  reactToMessage(id: string, emoji: string): Message {
    const m = this.data.messages.find((x) => x.id === id);
    if (!m || m.role !== 'assistant' || m.react) throw new HttpError(404, 'No such reply');
    const e = emoji ? oneEmoji(emoji) : '';
    if (e === undefined) throw new HttpError(400, 'Pick one emoji');
    if ((m.yours || '') === e) return m;
    delete m.yoursTold;
    if (e) m.yours = e;
    else delete m.yours;
    this.store.changed();
    return m;
  }

  /** Whether a lead turn left anything for you since `before`: words, a page, a form, a picture, a question or new work. */
  private saidSince(p: Project, before: { messages: Set<string>; tasks: Set<string> }): boolean {
    for (const m of this.data.messages) {
      if (m.projectId !== p.id || m.taskId || m.threadId || before.messages.has(m.id)) continue;
      if (m.role === 'assistant' ? !!m.text.trim() && !m.progress : m.role !== 'user' && m.role !== 'run') return true;
    }
    return this.data.tasks.some((t) => t.projectId === p.id && !before.tasks.has(t.id));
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
    for (const m of turn) if (m.role === 'run' || (m.role === 'assistant' && !m.told)) m.quiet = true;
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
          agent: z.enum(AGENT_IDS as [AgentId, ...AgentId[]]).optional().describe('Which AI runs the task, by its agent id from the list of AIs (claude, codex for ChatGPT, grok, gemini, antigravity, opencode, openrouter, custom for Your own API). Empty uses the AI of the model you name, or the project default.'),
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
          // Signed with the crew member's name, as the Mac shows it (older saved ones say "From the lead").
          this.sendTask(t.id, a.text, p.name);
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
      {
        name: 'write_first',
        description: 'What you look at for the owner by your own idea (schedule_prompt with asked false). Without arguments it lists it. on: false when the owner tells you not to write to them first, true when they want it again. drop: forget one, by its id.',
        shape: { on: z.boolean().optional(), drop: z.string().optional().describe('The id from the list, like w_12ab') },
        run: async (a) => this.goFirst.set(p, a),
      },
      ...this.routineTools(p),
      ...this.dataTools(p),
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
    // Notes saved before Message.app existed are your messages, with who wrote them in front.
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
      const made = await Promise.all(
        repos.map(async (f) => {
          if (inPlace) {
            const [st, baseCommit] = await Promise.all([folderState(f.path), git(f.path, ['rev-parse', 'HEAD']).then((s) => s.trim())]);
            const link = path.join(t.dir, f.name);
            if (!fs.existsSync(link)) linkDir(f.path, link);
            return { folderPath: f.path, folderName: f.name, path: f.path, baseBranch: st.branch, baseCommit, merged: false, inPlace: true };
          }
          await ensureExcluded(f.path);
          const dest = copyPath(f.path, branch);
          const [leftOut, base] = await Promise.all([uncommittedTop(f.path), addWorktree(f.path, dest, branch)]);
          // The task's folder keeps one entry per repo, pointing at its copy, so the agent sees them side by side.
          const link = path.join(t.dir, f.name);
          if (!fs.existsSync(link)) linkDir(dest, link);
          return { folderPath: f.path, folderName: f.name, path: dest, ...base, merged: false, branch, ...(leftOut.length ? { leftOut } : {}) };
        }),
      );
      t.worktrees.push(...made);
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
    if (t.readOnly) return;
    const p = this.store.project(t.projectId);
    const list = t.worktrees.filter((w) => !w.inPlace && !w.removed);
    if (!list.length) return;
    t.setup = [];
    const abort = new AbortController();
    this.aborts.set('task:' + t.id, abort);
    try {
      await Promise.all(
        list.map(async (w) => {
          const patterns = p.copyFiles ?? (await ignoredEnvFiles(w.folderPath));
          let copied: string[] = [];
          try {
            copied = copyInto(w.folderPath, w.path, patterns);
          } catch {
            /* a file that can't be read stays out */
          }
          const command = (p.setup?.[w.folderPath] ?? guessSetup(w.folderPath)).trim();
          const entry = { folderName: w.folderName, copied, ...(command ? { command, running: true } : {}) };
          t.setup!.push(entry);
          if (!command) return;
          t.line = 'Setting up its copy: ' + command;
          this.store.changed({ tasks: [t.id] });
          // npm ci with your folder's lock and a node_modules that matches it: cloned instead (copy-on-write, under a second).
          // Your folder is behind the copy (or its node_modules is): an earlier copy with these lock files had the same install.
          const kept = keptRoot(this.store.dir, w.folderPath);
          const cloned = (await cloneNodeModules(w.folderPath, w.path, command).catch(() => null)) || (await cloneKeptInstall(kept, w.path, command).catch(() => null));
          if (cloned) {
            // A setup that went fine says nothing in the job's talk (owner, 2026-12-21: technical noise); its entry keeps the record.
            Object.assign(entry, { running: false, ok: true, seconds: Math.round(cloned.seconds), cloned: true });
            return;
          }
          // Multi-folder repos: clone whichever sibling folders match and only run npm ci in the rest.
          const partial = await cloneMatchingDirs(w.folderPath, w.path, command).catch(() => null);
          const runCmd = partial ? partial.remainingCommand : command;
          if (!runCmd && partial) {
            Object.assign(entry, { running: false, ok: true, seconds: Math.round(partial.seconds), cloned: true });
            return;
          }
          const r = await runSetup(runCmd, w.path, abort.signal);
          // Kept for the next copy with the same lock files, before this task's agent touches anything.
          if (r.ok && (await keepInstall(kept, w.path, command).catch(() => false))) void this.loosely(tidyKept(this.store.dir)).catch(() => undefined);
          Object.assign(entry, { running: false, ok: r.ok, seconds: r.seconds, ...(r.output ? { output: r.output } : {}) });
          if (!r.ok) this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'system', text: `The setup command failed in ${w.folderName}: ${runCmd}. The task was told.` });
        }),
      );
    } finally {
      this.aborts.delete('task:' + t.id);
    }
    this.store.changed({ tasks: [t.id] });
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
    return { cwd: t.dir, allowed: [...this.writeRoots(t), ...p.folders.map((f) => f.path), this.files.dirOf(p.id), this.store.dir], data: this.store.dir };
  }

  private leadPrivacyScope(p: Project): PrivacyScope {
    return { cwd: this.leadHome(p), allowed: [this.leadHome(p), ...p.folders.map((f) => f.path), this.files.dirOf(p.id), this.store.dir], data: this.store.dir };
  }

  /** A protected place this tool call reaches that the owner hasn't already allowed for the task. */
  private privacyHit(t: Task, name: string, input: Record<string, unknown>): PrivacyHit | undefined {
    const h = toolHit(name, input, this.privacyScope(t));
    return h && !this.privacyAllowed.get(t.id)?.has(h.label) ? h : undefined;
  }

  /** What a protected place means for the call: you're asked, except for the app's own keys, which no agent gets. */
  private privacyRule(t: Task, name: string, input: Record<string, unknown>): PreCheck {
    const h = this.privacyHit(t, name, input);
    return h && (h.kind === 'keys' ? { decision: 'deny', message: privacyRefusal(h) } : { decision: 'ask' });
  }

  /** What the delete rules need to know about a task: its scratch folder, where its commands start, when it started. */
  private taskPaths(t: Task): TaskPaths {
    return { scratch: this.scratch.dir(t.id), cwd: t.dir, since: t.createdAt };
  }

  /** On start: scratch folders of Done tasks, and old ones of tasks that are gone, are deleted. */
  sweepScratch(): void {
    this.scratch.sweep(this.data.tasks);
  }

  /** What piles up on disk goes, in the background: scratch folders (see sweepScratch), and kept installs nothing uses. */
  async sweepDisk(): Promise<void> {
    await this.scratch.sweepLater(() => this.data.tasks);
    await tidyKept(this.store.dir);
  }

  /** Once a day, what every start does too: the server runs for weeks. Old history leaves the state (Store.tidy), and the disk is swept. */
  tidyDaily(): Promise<void> {
    if (this.store.tidy()) this.store.changed();
    return this.loosely(this.sweepDisk());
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
      let real = this.realPathCache.get(x);
      if (real === undefined) {
        try {
          real = realPath(x);
          if (this.realPathCache.size > 500) this.realPathCache.clear();
          this.realPathCache.set(x, real);
        } catch {
          real = '';
        }
      }
      if (real) out.add(real);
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
    // Steps never show while it works: they are worked out again when the turn ends.
    delete t.nextSteps;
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
    const chat: ReactChat = { projectId: t.projectId, taskId: t.id, ...(t.threadId ? { threadId: t.threadId } : {}) };
    const react = new TurnReaction(this.reactions, chat, this.reactTarget(t, prompt, delivered), this.waitedOnYou.delete(t.id), prompt, false, this.stampOf(t.agent || 'claude', t.model, t.effort));
    if (delivered.some((m) => m.role === 'user')) prompt = this.reactions.yours(chat) + prompt;
    if (t.sessionId && t.reactSession !== t.sessionId) prompt = REACT_NEWS + prompt;
    const before = new Set(this.data.messages.filter((m) => m.taskId === t.id).map((m) => m.id));
    const run = this.startRun({ projectId: t.projectId, taskId: t.id });
    const notes = this.telling(run, { projectId: t.projectId, taskId: t.id }, this.stampOf(t.agent || 'claude', t.model, t.effort), t.agent);
    // The job reports this turn is about show in its activity row.
    for (const m of delivered) if (m.app?.job) m.app.job.runId = this.runMessages.get(run);
    const agent: AgentId = t.agent || 'claude';
    const switched = !!t.sessionId && (t.sessionAgent || 'claude') !== agent;
    const by = this.stampOf(agent, t.model, t.effort);
    const handover = switched ? await this.handover(t, agent) : '';
    const accounts = accountRules(this.mcp, p, 'task');
    const heardOf = accountNews(accounts, { sessionId: switched ? undefined : t.sessionId, accountsTold: t.accountsTold });
    const res = await this.runEngine({ projectId: t.projectId, taskId: t.id }, {
      role: 'task',
      agent,
      agentKey: await this.agents?.key(agent),
      writeRoots: this.writeRoots(t),
      prompt: handover + heardOf.news + sayNews(agent) + prompt,
      // If its program can't open the earlier session any more, the new one starts from a short recap and the list.
      ...(!switched && t.sessionId ? { fallback: this.resumeRecap(t) } : {}),
      attachments: files,
      sessionId: switched ? undefined : t.sessionId,
      cwd: t.dir,
      env: this.scratch.env(t.id),
      extraDirs: [...readOnly, ...this.ownFolders(t), ...t.worktrees.filter((w) => !w.removed && !w.merged).map((w) => w.path), ...this.uploadsDir(p.id)],
      model: t.model,
      effort: t.effort,
      system: taskSystem(p, t, readOnly, this.memory.prompt(p.id, t), this.scratch.dir(t.id)) + this.skills.prompt(p.id) + (t.workflow ? workflowRules(t.workflow) : '') + this.dataStores.promptLines(p.id) + (computer ? computerRules(computer.label, 'task', computer) : '') + this.imageRules(p) + accounts + REACT_RULE + SAY_RULE + (t.threadId ? '' : OFFER_RULE) + this.groupRulesFor(t, p) + (this.inCrewChat(t) && chatShape(p) === 'plain' ? plainTaskRules(p) : '') + this.groupAppLines(p, t) + (t.threadId ? '' : crewRules(p, this.data.projects)),
      tools: [
        ...this.taskTools(t),
        this.artifactTool(p, { projectId: p.id, taskId: t.id, ...(this.groupOf(t) ? { groupId: this.groupOf(t)!.id } : {}) }, () => [...this.writeRoots(t), ...p.folders.map((f) => f.path), this.files.dirOf(p.id)], true),
        ...(t.workflow ? this.workflowTools(t, computer?.egoTools ? null : computer) : []),
        ...(t.worktrees.some((w) => !w.inPlace) ? [this.openPrTool(t), this.mergeTool(t)] : []),
        ...this.dataTools(p, t),
        ...this.imageTools(p, { projectId: p.id, taskId: t.id }, [...this.writeRoots(t), ...p.folders.map((f) => f.path)]),
        run.tool(),
        ...this.tellOwnerTools('task:' + t.id, notes),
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
      apiKey: (this.data.settings?.claudeVia || 'api-key') === 'claude-code' ? undefined : await this.secrets.get('claude'),
      canUseTool: async (name, input) => {
        const aside = this.runAside(t, name, input);
        return aside ? { allow: false, message: aside } : this.taskPermission(t, name, input);
      },
      mayStart: (own) => this.mayStart(p, own, t),
      permissionMode: p.commands === 'auto' ? 'auto' : 'default',
      preCheck: (name, input) => {
        const aside = this.runAside(t, name, input);
        return aside ? { decision: 'deny', message: aside } : this.taskRule(t, name, input);
      },
      ...this.liveHooks('task:' + t.id, { projectId: t.projectId, taskId: t.id }, t.dir),
      onText: (said) => {
        const s = react.text(said);
        if (!s) return;
        const toYou = this.midTurn.said('task:' + t.id, agent);
        last = this.addMessage({ projectId: t.projectId, taskId: t.id, role: 'assistant', text: s, by });
        react.said(last);
        notes.text(last, toYou);
        if (chooseQuestion(s) !== null) {
          card = last;
          cardStale = false;
          this.cardShown.add(t.id);
        }
      },
      onStep: (s, tool) => {
        s = accountStep(this.mcp, s, tool);
        // The call that ends the turn isn't work that goes on past your message.
        if (makesNotes(tool)) this.midTurn.stepped('task:' + t.id, agent, answerReminder);
        const marked = notes.step(tool);
        if (tool && !ONLY_LOOKS.test(tool)) this.editedAt.set(t.id, Date.now());
        if (card && makesNotes(tool)) cardStale = true;
        if (last?.progress) last = undefined;
        // The screen shows "Using <computer>" only for a little while after a computer step, not for the whole turn.
        if (ownToolName(tool || '').startsWith('computer_')) t.computerAt = Date.now();
        // The run keeps every step; the task keeps only its latest, for its card while it works.
        t.steps = [s];
        t.line = shimmerTitle(s) + '.';
        t.updatedAt = Date.now();
        this.touch(p, t.title + ': ' + shimmerTitle(s), t);
        this.keepRunLast(run);
        this.hinted(run, { projectId: t.projectId, taskId: t.id }, marked, () => run.step(s, tool));
      },
      onThinking: (s) => {
        this.keepRunLast(run);
        this.hinted(run, { projectId: t.projectId, taskId: t.id }, [], () => run.thinking(s));
      },
      onToolUse: (name, input) => {
        if (ownToolName(name) === 'tell_owner') notes.replies();
        // An agent opening Finder, an app or a file from its shell: logged, so it can be told apart from the app's own.
        if (name === 'Bash') for (const o of shellOpens(String(input.command || ''))) logOpen('from an agent\'s shell', o, `task ${t.id} (${t.title})`);
        const bg = nativeBackground(name, input);
        if (bg) this.nativeBg.set(t.id, [...(this.nativeBg.get(t.id) || []), bg]);
      },
      onTokens: (sessionId, total) => {
        const used = turnUse(t.sessionTokens, sessionId, total);
        run.run.tokens = addUse(run.run.tokens, used);
        t.tokens = addUse(t.tokens, used);
        this.usageLog.add(Date.now(), agent, t.projectId, t.id, used);
        t.sessionTokens = sessionId ? { ...total, sessionId } : undefined;
        const runMsgId = this.runMessages.get(run);
        this.store.changed({ tasks: [t.id], ...(runMsgId ? { messages: [runMsgId] } : {}) });
      },
      onContext: (n) => (t.context = n),
      onWindow: (n) => (t.modelWindow = n),
      // The CLI gave up on a call to the app while it waited on you: your answer has nowhere to go in this turn.
      onToolDropped: () => this.dropWaiter(t),
      signal: abort.signal,
    });
    const halted = this.halted.get(t.id);
    this.endRun(run, halted === 'stopped' || halted === 'interjected' ? 'stopped' : res.error ? 'failed' : undefined);
    this.aborts.delete('task:' + t.id);
    this.dropWaiter(t, true);
    if (!halted && !res.error) this.agents?.signInWorked(agent);
    if (res.sessionId) {
      t.sessionId = res.sessionId;
      t.sessionAgent = agent;
      t.reactSession = res.sessionId;
      t.accountsTold = heardOf.told;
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
    // What you wrote while it worked and never got an answer to goes first: the next turn answers it.
    if (halted || res.error) this.owedLater('task:' + t.id, (t.notices ||= []));
    else {
      const owed = this.midTurn.end('task:' + t.id);
      if (owed.length) this.queueTurn(t, () => this.taskTurn(t, owedPrompt(owed.map((o) => o.text)), owed.flatMap((o) => o.files), owed.map((o) => o.msg)));
    }
    const emoji = react.end(!halted && !res.error);
    if (emoji.reacted) this.hushRun(run, before);
    if (emoji.bounce) this.queueTurn(t, () => this.taskTurn(t, emoji.bounce!, [], delivered));
    if (!t.notices?.length) delete t.notices;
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
    const empty = !answered && !halted && !res.error && !pick && !t.question && !bgLeft.length && !this.jobsOpen(t);
    const nothing = empty && waits && (!last || asksNothing(last.text));
    const lost = !sentBack && (nothing || (empty && unfinished && !!last && !this.lookBefore.has(t.id) && waitsForPick(last.text)));
    // In a thread, the reply goes up first, before the task's status settles (Ready, Done) and before that sends a
    // notification: the owner sees the reply, then the bot stop, then the ping. Settling can take seconds (git looks).
    // A reply the app sends back for its options stays out of the thread; the one with the options goes there.
    if (t.threadId && !halted) {
      const shown = this.data.messages.length;
      this.threadReply(t, res.error || (lost && nothing) ? undefined : last);
      const copy = this.data.messages[shown];
      if (last && copy?.threadId === t.threadId) this.reactions.shownAs(last.id, copy.id);
    }
    // A plain crew chat has no task to open: what the turn ended on goes in the chat in full, the same way.
    else if (!t.threadId) this.plainReply(t, halted || res.error ? undefined : last, !!halted || (lost && nothing));
    if (halted === 'stopped') {
      this.pauseQueued(t.projectId, t.id);
      this.setQuestion(t, { kind: 'error', text: 'You stopped this task.', options: ['Continue'] });
      p.pending.push(`Task "${t.title}" (${t.id}) was stopped by the owner.`);
    } else if (halted === 'interjected') {
      // Your message is in the chat and answered next: nothing to say about it.
    } else if (res.error && (res.signIn || isSignInError(res.error))) {
      // Sign-in expired: Needs you, with Sign in on the card; Continue picks up on the same session once you're back.
      this.agents?.signInFailed(agent);
      const via = this.agents?.lostSignIn(agent) === 'key' ? 'key' : 'plan';
      this.setQuestion(t, { kind: 'error', signIn: agent, text: signInLine(AGENTS[agent].label, via).replace(/ to carry on\.$/, ', and it carries on from here.'), options: ['Continue'] });
      p.pending.push(`Task "${t.title}" (${t.id}) stopped: its ${AGENTS[agent].label} sign-in expired.`);
    } else if (res.error) {
      const old = await this.tooOld(agent, res.error);
      this.setQuestion(t, { kind: 'error', text: old || res.error, options: ['Retry'], ...(old ? { update: agent } : {}) });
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
      delete t.nextIdea;
    } else if (!this.finished.has(t.id) && t.status === 'working' && !answered) {
      const runningJobs = this.jobs.runningFor(t.id);
      if (this.jobsOpen(t)) {
        // Offloaded work to a background job: stay calmly Working until it reports back.
        t.line = !runningJobs.length ? 'Reading the result…' : runningJobs.length === 1 ? `Waiting on ${runningJobs[0].label}…` : `Waiting on ${runningJobs.length} background jobs…`;
        t.updatedAt = Date.now();
      } else if ((bgLeft.length || (checkIn && this.checkIns.active(t.id))) && this.checkIns.schedule(t.id, bgLeft)) {
        // It left Claude's own background work running: the app checks back on it every few minutes, a few times.
        checking = true;
        const labels = this.checkIns.labels(t.id);
        t.line = `Checking back on ${labels.length === 1 ? labels[0] : 'its background work'} in 5 minutes…`;
        t.updatedAt = Date.now();
      } else if (this.reactions.waitsIn(t.id) && !this.lookBefore.has(t.id)) {
        // It promised you a reply (reactions.ts): calmly Working until what it waits for is over.
        t.line = this.reactions.waitsIn(t.id)!.line + '.';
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
    // Next steps come last, from where the work stands now. A turn that only answered you shows the same true step.
    await this.showSteps(t).catch(() => undefined);
    // The plan moves on now that the status has settled (its reply went up above).
    if (t.threadId && !halted) this.settleThread(t.threadId);
    this.plainTold.delete(t.id);
    this.tellUnsaved(p, t);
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
    if (all.slice(at + 1, end).some((m) => mine(m) && (steers(m) || m.role === 'form'))) return last;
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
    t.question = undefined;
    t.updatedAt = Date.now();
    if (was?.settled) {
      // Only asked about merged or finished work: it goes back to settled, and the copy made for the question goes again.
      t.settled = was.settled;
      if (was.reopenedAt) t.reopenedAt = was.reopenedAt;
      else delete t.reopenedAt;
    }
    if (t.status === 'done' || was?.settled) void this.loosely(this.removeCopies(t).then(() => this.store.changed()));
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
    // Next steps would only sit under the choice card.
    delete t.nextSteps;
    delete t.nextIdea;
    t.status = 'needs';
    t.question = undefined;
    t.line = replyText(what);
    t.updatedAt = Date.now();
    const p = this.store.project(t.projectId);
    const told = this.crewNews(t, 'ask', what, 'pick');
    p.pending.push(`Task "${t.title}" (${t.id}) waits for the owner's pick: ${brief(what)}${told ? TOLD : ''}`);
    this.touch(p, chatShape(p) === 'plain' ? replyText(what) : t.title + ': ' + replyText(what), t);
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
          out.push(folder?.host === 'github' ? `Can't merge ${pr.url} from the app: it needs the GitHub CLI (gh), signed in under Settings, Git. Merge it on GitHub, or with gh.` : `Can't merge ${pr.url} from the app: it isn't signed in to ${folder?.host || 'that host'}. Merge it there.`);
          continue;
        }
        // Merged or closed already (by the agent with gh, or on the host): say so rather than fail to merge it.
        const now = await api.refresh(folder, pr.number).catch(() => undefined);
        if (now && now.state !== 'open') {
          Object.assign(pr, { state: now.state, updatedAt: Date.now() });
          this.prLine(pr, true);
          out.push(`${pr.url} is already ${now.state}.`);
          continue;
        }
        try {
          await api.mergePr(folder, pr.number, method);
          Object.assign(pr, { state: 'merged', updatedAt: Date.now() });
          out.push('Merged ' + pr.url + '.');
          this.prLine(pr, true);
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
        description: 'Replace the "Fixed and left" checklist for multi-step work (2–8 short items). Send the full list each call.',
        shape: {
          items: z.array(z.object({ text: z.string().describe('Short plain item'), done: z.boolean() })).max(12),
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
          ? 'Mark the task done once checklist items are complete. Commits changes and marks Ready until merged (or Resolved if nothing to merge and no files/ongoing edits).'
          : 'Mark the task done once checklist items are complete. Resolves right away unless you created files or the owner is still sending changes.',
        shape: {
          summary: z.string().describe(t.worktrees.length ? '1–2 plain sentences: what changed and test status' : '1–2 plain sentences: what you found or made'),
          notes: z
            .array(z.object({
              text: z.string().describe('One short plain sentence that makes sense on its own later'),
              path: z.string().optional().describe('Memory file path from index, e.g. git/rules.md'),
              summary: z.string().optional().describe('Only when path is a new file: one line on what it holds and when to open it'),
              replaces: z.string().optional().describe('Id of a memory note this one corrects or makes out of date'),
            }))
            .max(3)
            .optional()
            .describe('Lasting facts a later task would get wrong without them, 3 at most; most tasks have none. Not what this task did, not what is only true for now (a failing check, a pull request’s state), not what the code or memory already says, never a password or key'),
          incomplete: z.string().optional().describe('If something failed or is missing: one plain sentence'),
          ...(t.worktrees.length
            ? {
                nothing_to_merge: z.boolean().optional().describe('True only for look-at deliverables (mock/report/page) not meant to merge into the repo.'),
                pr: z.object(PR_SHAPE).optional().describe('PR description used when a PR is opened for this task (same fields as open_pr).'),
              }
            : {}),
          waiting_on_owner: z
            .boolean()
            .optional()
            .describe('True when waiting on owner pick (plan/mock/options). Put the question and full options in a [!CHOOSE] block in your last reply.'),
          resolve: z
            .boolean()
            .optional()
            .describe('True only when the owner explicitly said to close/mark done.'),
          ...(t.routineId
            ? {
                quiet: z
                  .boolean()
                  .optional()
                  .describe('True when this routine found nothing new; resolves silently.'),
              }
            : {}),
          next_steps: z
            .array(
              z.object({
                label: z.string().describe('Short tappable label, e.g. "Add a test for empty lists"'),
                line: z.string().optional().describe('Short line on what happens'),
              }),
            )
            .optional()
            .describe('At most one idea for what to do next. Leave it out when none is really useful. Never opening, merging or fixing a pull request, or closing the task: the app offers those itself.'),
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
          const wait = !a.resolve && !this.saidDone(t) ? this.notYet(t) : undefined;
          if (wait) return wait;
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
          this.finished.add(t.id);
          if (!a.resolve && !this.saidDone(t) && (await this.onlyAnswered(t))) {
            this.backToReady(t, this.askedAfterReady.get(t.id));
            return 'Nothing changed since the last time you finished, so the task stays as it was. Stop here.';
          }
          await this.markReady(t, a.summary, a.notes || [], a.incomplete, a.nothing_to_merge === true, a.next_steps, a.quiet === true, a.resolve === true);
          if (t.status === 'done') return 'Resolved: there is nothing to merge, so the task is closed. Stop here.';
          return t.hasChanges === false && !t.report?.incomplete
            ? 'Ready: nothing to merge, but the owner has your files to look at or is still sending changes. It is Resolved when they say it is done (then call finish with resolve: true). Stop here.'
            : 'Ready: it is Resolved once its work is merged. Stop here.';
        },
      },
      {
        name: 'hand_to_lead',
        description: 'Pass an out-of-scope owner request (another repo or separate task) to the lead. Returns at once; carry on with your own work.',
        shape: {
          request: z.string().describe("Owner's request in their words"),
          context: z.string().optional().describe('Why it is out of scope plus paths/errors/findings for the lead'),
        },
        run: async (a) => this.handToLead(t, a.request, a.context),
      },
      {
        name: 'switch_model',
        description: 'Only when asked to switch model or AI. Applies from next turn: confirm in one line and end your turn.',
        shape: {
          model: z.string().describe('Named model or AI, e.g. "Sonnet 5.5" or "ChatGPT"'),
          effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
          full_history: z.boolean().optional().describe('Only when asked to carry the full conversation (costs more).'),
        },
        run: async (a) => this.switchModelTool(t, a.model, a.effort, a.full_history),
      },
      ...(t.worktrees.length || this.prsOf(t).length
        ? [
            {
              name: 'list_prs',
              description: 'List pull requests of this task and their state.',
              shape: {},
              run: async () => prLines(this.prsOf(t)),
            } satisfies ToolSpec,
          ]
        : []),
      ...this.backgroundJobTools(this.taskJobs(t)),
      ...(t.threadId
        ? [
            {
              name: 'ask_bot',
              description: 'Hand part of the work to another bot in this group thread: their result, or work in their area. They get your ask at once and their answer comes back to you. Carry on with your own part meanwhile.',
              shape: { bot: z.string().describe('Their name, as listed in your instructions'), ask: z.string().describe('A clear ask with what they need to know, like "The page is live at https://…; draft the announcement post."') },
              run: async (a: { bot: string; ask: string }) => this.askBot(t, a.bot, a.ask),
            } satisfies ToolSpec,
          ]
        : [this.askCrewTool(this.store.project(t.projectId), { taskId: t.id })]),
    ];
  }

  /** Work that goes on after a turn, or has just ended and wasn't told yet: the task isn't Ready while there is any. */
  jobsOpenIn(projectId: string, taskId?: string): boolean {
    return taskId ? this.jobs.runningFor(taskId).length > 0 || this.reporting.has(taskId) : this.jobs.ofChat(projectId).some((j) => j.status === 'running');
  }

  private jobsOpen(t: Task): boolean {
    return this.jobs.runningFor(t.id).length > 0 || this.reporting.has(t.id);
  }

  /** Why a task can't be Ready yet, for the agent that called finish. */
  private notYet(t: Task): string | undefined {
    const owed = this.midTurn.unanswered('task:' + t.id);
    if (owed.length) return `Not yet. The owner wrote while you worked and has no answer: ${owed.map((o) => '"' + o.text.slice(0, 300) + '"').join(', ')}. Answer, do what it asks, then call finish.`;
    const running = this.runningNow(t.projectId, t.id);
    if (running.length) return `Not yet. Still running: ${running.map((j) => `"${j.label}" (${j.id}, ${j.ran})`).join(', ')}. End your turn: you are woken with the result, then finish. If you don't need it any more, stop it with stop_job first.`;
    if (this.reporting.has(t.id)) return 'Not yet. A background job has just ended. End your turn: you are woken with its result.';
    return undefined;
  }

  /** A whole test run inside a turn keeps Claude from hearing you: it is asked, once per command, to run it in the background. */
  private runAside(t: Task, name: string, input: Record<string, unknown>): string | undefined {
    if (name !== 'Bash' || (t.agent || 'claude') !== 'claude' || input.run_in_background === true) return undefined;
    const command = String(input.command || '');
    if ((typeof input.timeout === 'number' && input.timeout <= 60_000) || !runsEverything(command)) return undefined;
    const told = this.sentAside.get(t.id) || new Set<string>();
    if (told.has(command)) return undefined;
    told.add(command);
    this.sentAside.set(t.id, told);
    return RUN_IN_BACKGROUND;
  }

  private stampCode(job: BackgroundJob) {
    const t = this.data.tasks.find((x) => x.id === job.taskId);
    const copies = t?.worktrees.filter((w) => !w.removed && !w.merged) || [];
    if (copies.length) this.jobCode.set(job.id, copies.map((w) => ({ path: w.path, code: codeState(w.path) })));
  }

  /** The files its agent changed while the job ran: then its result says nothing about them. */
  private async changedDuring(job: BackgroundJob): Promise<string[]> {
    const then = this.jobCode.get(job.id) || [];
    this.jobCode.delete(job.id);
    // A check can write files itself (reports, snapshots). Only what the agent did since counts.
    if ((this.editedAt.get(job.taskId) || 0) <= job.startedAt) return [];
    const lists = await Promise.all(then.map(async (c) => filesSince(c.path, await c.code).catch(() => [])));
    return lists.flat();
  }

  private taskJobs(t: Task): JobOwner {
    return {
      projectId: t.projectId,
      taskId: t.id,
      dir: t.dir,
      logDir: this.scratch.dir(t.id),
      env: this.scratch.env(t.id),
      roots: () => [...this.writeRoots(t), t.dir],
      allow: (command) => this.taskPermission(t, 'Bash', { command }),
    };
  }

  /** App-managed background command tools: survive across turns and wake the task or chat on exit, whatever its AI. */
  private backgroundJobTools(o: JobOwner): ToolSpec[] {
    const mine = () => (o.taskId ? this.jobs.list(o.taskId) : this.jobs.ofChat(o.projectId));
    const find = (id: unknown) => mine().find((j) => j.id === String(id));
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
          const ok = await o.allow(command);
          if (!ok.allow) return 'Not allowed: ' + ok.message;
          const dir = a.cwd ? path.resolve(o.dir, String(a.cwd)) : o.dir;
          if (!o.roots().some((r) => inside(r, dir))) return 'Working directory must stay inside your task folder.';
          const job = this.jobs.start({
            projectId: o.projectId,
            taskId: o.taskId,
            label: String(a.label || command.split('\n')[0].slice(0, 48)),
            command,
            cwd: dir,
            env: o.env,
            logDir: o.logDir,
            maxMinutes: typeof a.max_minutes === 'number' ? a.max_minutes : undefined,
          });
          this.stampCode(job);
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
            const list = mine();
            if (!list.length) return 'No background jobs in this task.';
            return list
              .map((j) => `${j.id} · ${j.label} · ${j.status}${j.exitCode !== undefined && j.exitCode !== null ? ` (exit ${j.exitCode})` : ''}`)
              .join('\n');
          }
          if (!find(a.job_id)) return this.jobs.get(String(a.job_id)) ? 'That job belongs to another task.' : 'No such background job in this task.';
          const { job, text } = this.jobs.readLog(String(a.job_id), a.tail_lines ?? 80);
          const sec = Math.max(1, Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000));
          return `Job "${job.label}" (${job.id}) · ${job.status}${job.exitCode !== undefined && job.exitCode !== null ? ` (exit ${job.exitCode})` : ''} · ${sec}s\n${job.logPath ? `Log: ${job.logPath}\n` : ''}\n${text || '(no output yet)'}`;
        },
      },
      {
        name: 'stop_job',
        description: 'Stop a running background job in this task.',
        shape: { job_id: z.string() },
        run: async (a) => {
          const j = find(a.job_id);
          if (!j) return 'No such background job in this task.';
          this.jobs.stop(j.id, 'agent');
          return `Stopping "${j.label}" (${j.id}).`;
        },
      },
    ];
  }

  /** A background job ended: its chat shows it, and its agent gets the result (in the running turn, or a new one). */
  private onJobExit(job: BackgroundJob) {
    if (!job.taskId) return this.chatJobExit(job);
    const t = this.data.tasks.find((x) => x.id === job.taskId);
    if (!t) return;
    const sec = Math.max(1, Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000));
    if (job.status === 'stopped' || t.status === 'done') {
      this.jobCode.delete(job.id);
      const app = this.jobReport(job, job.status === 'done' ? 'passed' : job.status === 'stopped' ? 'stopped' : 'failed', sec * 1000);
      const msg = this.addMessage({ projectId: t.projectId, taskId: t.id, ...sentAs(jobLine(app.job!), { app }) });
      // The agent stopped it itself: that belongs to the turn it is in.
      const live = job.stoppedBy === 'agent' ? this.liveRun(t) : undefined;
      if (live) msg.app!.job!.runId = live.id;
      if (job.stoppedBy === 'you' && t.status !== 'done') this.tellStopped('task:' + t.id, job, (t.notices ||= []));
      // If the user stopped the job and no other jobs are running, clear the "Waiting on ..." line.
      if (!this.jobs.runningFor(t.id).length && t.status === 'working' && !t.busy && !this.drainTaskQueue(t)) {
        this.setQuestion(t, { kind: 'error', text: `You stopped "${job.label}".`, options: ['Continue'] });
      }
      return;
    }
    this.reporting.set(t.id, (this.reporting.get(t.id) || 0) + 1);
    void this.loosely(
      this.reportJob(t, job, sec)
        .catch((e) => console.error('[job report]', job.id, e))
        .finally(() => {
          const n = (this.reporting.get(t.id) || 1) - 1;
          if (n > 0) this.reporting.set(t.id, n);
          else this.reporting.delete(t.id);
        }),
    );
  }

  /** You stopped a job: its agent hears it, or it takes the job for broken and runs it again. */
  private tellStopped(key: string, job: BackgroundJob, notices: string[]) {
    const words = ownerStopped(job.label);
    void this.loosely(this.midTurn.tell(key, words).then((told) => void (told || notices.push(words))));
  }

  private liveRun(t: Task): Message | undefined {
    return this.data.messages.find((m) => m.taskId === t.id && m.run?.live);
  }

  private async reportJob(t: Task, job: BackgroundJob, sec: number) {
    const changed = await this.changedDuring(job);
    if (!this.data.tasks.includes(t)) return;
    const app = this.jobReport(job, job.status === 'done' ? 'passed' : 'failed', sec * 1000);
    if (changed.length) app.job!.old = true;
    const older = changed.length
      ? `\n\n[It ran on older code: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''} changed after it started. Don't call that code checked: run what those changes touch again, once, before you finish.]`
      : '';
    const live = this.liveRun(t);
    if (job.moved) {
      // Its AI hears the result by itself. That the code moved on since is the app's to say.
      const msg = this.addMessage({ projectId: t.projectId, taskId: t.id, ...sentAs(jobLine(app.job!), { app }) });
      if (live) msg.app!.job!.runId = live.id;
      if (older && !(await this.midTurn.tell('task:' + t.id, `[from the app] "${job.label}" has ended.${older}`))) (t.notices ||= []).push(older.trim());
      return;
    }
    const prompt = this.jobPrompt(job, sec) + older;
    if (this.running(t)) {
      if (live && (await this.midTurn.tell('task:' + t.id, prompt))) {
        const msg = this.addMessage({ projectId: t.projectId, taskId: t.id, ...sentAs(jobLine(app.job!), { app }) });
        msg.app!.job!.runId = live.id;
        return;
      }
      if (this.running(t)) return void this.enqueuePrompt({ projectId: t.projectId, taskId: t.id, text: jobLine(app.job!), prompt, app, kind: 'next' });
    }
    t.question = undefined;
    t.status = 'working';
    const msg = this.addMessage({ projectId: t.projectId, taskId: t.id, ...sentAs(jobLine(app.job!), { app }) });
    this.store.changed();
    this.queueTurn(t, () => this.taskTurn(t, prompt, [], [msg]));
  }

  private jobPrompt(job: BackgroundJob, sec: number): string {
    const outcome = job.status === 'done' ? 'passed' : `failed (exit ${job.exitCode ?? '?'})`;
    let tail = job.tail || '';
    try {
      tail = this.jobs.readLog(job.id, 120).text;
    } catch {}
    return (
      `[Background job "${job.label}" (${job.id}) finished: ${outcome} in ${jobTime(sec * 1000)}. Full log: ${job.logPath || '(none)'}]\n\n` +
      `Last lines of output:\n${outside('the job’s output', tail || '(no output)')}\n\nCarry on from here.`
    );
  }

  /** The same for a job of a crew member's own chat. */
  private chatJobExit(job: BackgroundJob) {
    const p = this.data.projects.find((x) => x.id === job.projectId);
    if (!p) return;
    const sec = Math.max(1, Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000));
    const app = this.jobReport(job, job.status === 'done' ? 'passed' : job.status === 'stopped' ? 'stopped' : 'failed', sec * 1000);
    const text = jobLine(app.job!);
    if (job.status === 'stopped' || job.moved) {
      this.addMessage({ projectId: p.id, ...sentAs(text, { app }) });
      if (job.stoppedBy === 'you') this.tellStopped('lead:' + p.id, job, p.pending);
      if (!this.leadRunning(p)) this.drainLeadQueue(p);
      return;
    }
    const prompt = this.jobPrompt(job, sec);
    if (this.leadRunning(p)) return void this.enqueuePrompt({ projectId: p.id, text, prompt, app, kind: 'next' });
    const msg = this.addMessage({ projectId: p.id, ...sentAs(text, { app }) });
    this.queueLead(p, () => this.leadTurn(p, prompt, [], undefined, [msg]));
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
      const app = this.jobReport(job, 'running', now - job.startedAt);
      let tail = job.tail || '';
      try {
        tail = this.jobs.readLog(job.id, 40).text;
      } catch {}
      const prompt =
        `[Background job "${job.label}" (${job.id}) is still running and ${said}. Full log: ${job.logPath || '(none)'}]\n\n` +
        `Last lines of output:\n${outside('the job’s output', tail || '(no output)')}\n\n` +
        `Look at what it is waiting on. If it hangs or can never finish (it waits on something only the owner can do, say), stop it with stop_job and tell the owner what is needed. ` +
        `If it is fine, say in one short line what it waits on and end your turn: the app wakes you when it exits, and does not ask about this job again.`;
      if (this.running(t) || this.turnsLeft.has(t.id)) this.enqueuePrompt({ projectId: t.projectId, taskId: t.id, text: jobLine(app.job!), prompt, app, kind: 'next' });
      else {
        const msg = this.addMessage({ projectId: t.projectId, taskId: t.id, ...sentAs(jobLine(app.job!), { app }) });
        this.queueTurn(t, () => this.taskTurn(t, prompt, [], [msg]));
      }
    }
  }

  /** What a job's report shows in the chat. The agent gets the full one, in its prompt. */
  private jobReport(job: BackgroundJob, state: JobReport['state'], ms: number): AppSent {
    let tail = job.tail || '';
    try {
      tail = this.jobs.readLog(job.id, JOB_TAIL_LINES).text;
    } catch {}
    tail = tail.split('\n').slice(-JOB_TAIL_LINES).join('\n').slice(-JOB_TAIL_CHARS).trimEnd();
    return {
      kind: 'job',
      job: {
        id: job.id,
        label: job.label,
        state,
        ms,
        ...(typeof job.exitCode === 'number' && state === 'failed' ? { exitCode: job.exitCode } : {}),
        ...(tail ? { tail } : {}),
        ...(state === 'stopped' && job.stoppedBy !== 'agent' ? { byYou: true as const } : {}),
      },
    };
  }

  /**
   * A job's output for its row: the newest lines from memory, or with `full` its log file (the last 1 MB). The file is
   * there after a restart too, until its task is resolved and its scratch folder goes.
   */
  jobLog(id: string, lines: number, full: boolean): { job?: BackgroundJob; text: string } {
    if (!full) return this.jobs.readLog(id, lines);
    const job = this.jobs.get(id);
    const taskId = job?.taskId || this.data.messages.find((m) => m.app?.job?.id === id)?.taskId;
    if (!taskId) throw new HttpError(404, 'No such background job');
    const file = path.join(this.scratch.dir(taskId), `${id}.log`);
    if (!fs.existsSync(file)) throw new HttpError(404, 'This log is gone. Logs are cleared when the task is resolved.');
    const max = 1024 * 1024;
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, max));
      fs.readSync(fd, buf, 0, buf.length, Math.max(0, size - max));
      return { ...(job ? { job } : {}), text: buf.toString('utf8') };
    } finally {
      fs.closeSync(fd);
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

  private async markReady(t: Task, summary: string, notes: (string | Partial<FinishNote>)[], incomplete?: string, nothingToMerge = false, steps?: unknown, quiet = false, resolve = false) {
    // When it finished before: the owner's messages since then are change notes on that work.
    const before = t.readyAt;
    let files = 0;
    const changed: { w: Worktree; files: ReviewFile[] }[] = [];
    const changedByWorktree = new Map<Worktree, ReviewFile[]>();
    // Each part of settling shows as the task's live line, so you see what the app does before it says Ready.
    const repos = t.worktrees.some((w) => !w.inPlace && !w.removed);
    const step = <T,>(words: string, work: () => Promise<T>) => (repos ? this.appStep(t, words, work) : work());
    await step('Saving the work', async () => {
      const results = await Promise.all(
        t.worktrees.map(async (w) => {
          await saveWork(w, t.title, () => this.whoOf(t.projectId));
          const list = await changedFiles(w).catch(() => []);
          return { w, list };
        }),
      );
      for (const { w, list } of results) {
        changedByWorktree.set(w, list);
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
    const left = outputs ? { prs: [], repos: [] } : await step(t.status === 'ready' || t.status === 'done' ? 'Wrapping up' : 'Marking it ready', () => this.unmerged(t, false, changedByWorktree));
    const toMerge = left.prs.length > 0 || left.repos.length > 0;
    const made = writtenFiles(t);
    // Nothing to merge, but not finished for the owner either: files it made for them to look at or keep, or work
    // they are still sending changes on. It stays Ready (with steps to go on) until they say it's done.
    const open = !toMerge && !incomplete?.trim() && !resolve && !this.saidDone(t) && !t.routineId && (made.length > 0 || this.ownerSince(t, before) || !!t.reopenedAt);
    const done = !toMerge && !incomplete?.trim() && !open;
    t.readyAt = Date.now();
    t.question = undefined;
    t.updatedAt = Date.now();
    const kept = notes.map((x): FinishNote => (typeof x === 'string' ? { text: x } : { text: String(x?.text || ''), path: x?.path, summary: x?.summary, replaces: x?.replaces })).filter((x) => x.text.trim());
    t.report = { files: made, notes: kept.length, ...(incomplete?.trim() ? { incomplete: incomplete.trim() } : {}), ...(copied ? { addedToRepo: copied } : {}) };
    const idea = this.ideaOf(t, steps);
    if (idea) t.nextIdea = idea;
    if (nothingToMerge || outputs) t.nothingToMerge = true;
    else delete t.nothingToMerge;
    const p = this.store.project(t.projectId);
    const told = this.crewNews(t, 'done', t.summary || incomplete || '');
    for (const n of kept) {
      // Kept by themselves, marked New in Memory, in the file the task named (made if new). The same words twice aren't
      // saved again, and a secret never is.
      if (this.memory.same(t.projectId, n.text) || looksSecret(n.text)) continue;
      const path = cleanPath(n.path) || undefined;
      try {
        const summary = path ? (n.summary && !looksSecret(n.summary) ? n.summary : titleFromPath(path)) : undefined;
        this.memory.save(p, { text: n.text, path, summary, replaces: n.replaces, source: 'From ' + t.title + ', ' + day(), taskId: t.id, unseen: true, fold: true });
      } catch {
        this.memory.save(p, { text: n.text, source: 'From ' + t.title + ', ' + day(), taskId: t.id, unseen: true });
      }
    }
    if (done && (t.routineId || resolve || this.saidDone(t))) {
      // A routine run, or you (or the agent, asked by you) said it's done: nothing to merge, so it resolves now.
      this.markDone(t, t.summary || 'Finished', true, quiet);
      // markDone leaves a plain crew's row alone: this is a real result, so the row reads it.
      if (chatShape(p) === 'plain' && !t.quiet) this.touch(p, runSaid(t), t);
      return;
    }
    if (done) {
      // Finished with nothing to merge: it stays Ready so you can find it and follow up, and resolves after its quiet days.
      // Its pull request was already merged (the agent merged it itself, e.g. with gh): that counts as merged.
      t.settled = { kind: this.prsOf(t).some((r) => r.state === 'merged') ? 'merged' : 'finished', at: Date.now() };
      void this.loosely(this.removeCopies(t).then(() => this.store.changed()));
    } else delete t.settled;
    t.status = 'ready';
    this.setSteps(t, left);
    const said = replyText(t.summary);
    t.line = files ? `${files} ${files === 1 ? 'file' : 'files'} changed. ${said}` : said;
    if (t.routineId) this.routines.recordFinished(t.routineId, t.id, 'ready', said);
    p.pending.push(`Task "${t.title}" (${t.id}) is ready: ${brief(t.summary)}${told ? TOLD : ''}`);
    this.touch(p, chatShape(p) === 'plain' ? runSaid(t) : t.title + ' is ready', t);
    this.store.changed();
    this.checkScheduled();
    if (t.inPlace) this.startWaiting();
  }

  /**
   * What of a task's work isn't merged yet: open pull requests, and repos with changes on their branch that no open or
   * merged pull request carries. A pull request carries a repo when it is from the branch the copy is on now, and
   * merged means what the host says, so a squash merge (its commits never reach the base) counts too. With
   * closedDrops, a repo whose pull request was closed counts as dropped. A task working straight in your folder has
   * its changes there already.
   */
  private async unmerged(t: Task, closedDrops = false, precomputed?: Map<Worktree, ReviewFile[]>): Promise<{ prs: PullRequest[]; repos: Worktree[] }> {
    const prs = this.prsOf(t);
    const open = prs.filter((r) => r.state === 'open' || r.state === 'untracked');
    const repos: Worktree[] = [];
    for (const w of t.worktrees) {
      if (w.merged || w.inPlace) continue;
      const branch = await this.branchOf(t, w);
      if (prs.some((r) => r.folderName === w.folderName && (!r.branch || r.branch === branch) && (r.state !== 'closed' || closedDrops))) continue;
      const list = precomputed?.get(w) ?? (await changedFiles(w).catch(() => []));
      if (list.length) repos.push(w);
    }
    return { prs: open, repos };
  }

  /** A pull request's one line in each of its tasks' chats, as it stands now (shared/pr-line.ts). create: also where it has none. */
  private prLine(pr: PullRequest, create = false): void {
    for (const t of this.data.tasks) {
      if (!prOfTask(pr, t.id)) continue;
      const repos = new Set([...t.worktrees.map((w) => w.folderName), ...this.prsOf(t).map((r) => r.folderName)]);
      const words = prSays(pr, repos.size > 1);
      const line = prLineOf(pr.id, words);
      const had = this.data.messages.filter((m) => m.pr?.id === pr.id && m.taskId === t.id && !m.quiet).pop();
      if (had ? had.text === line.text && had.pr!.more === line.pr!.more : !create) continue;
      if (had && !words.problem) {
        Object.assign(had, line);
        continue;
      }
      if (had) had.quiet = true;
      this.addMessage({ projectId: pr.projectId, taskId: t.id, role: 'system', ...line });
    }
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

  /** The agent's idea for this task, if one is worth showing: new here, and not about a pull request that is gone. */
  private ideaOf(t: Task, raw: unknown): NextStep | undefined {
    return pickIdea(raw, (label) => mendsPr(label) || !!t.ideasOffered?.includes(sameStep(label)) || namesGonePr(label, this.prsOf(t)));
  }

  /**
   * Works out a task's next steps from what is really there: what its pull requests need (shipSteps), then the
   * agent's idea. With nothing left to ship, Mark it done closes the list, so closing it is one tap.
   */
  private setSteps(t: Task, left: { prs: PullRequest[]; repos: Worktree[] }): void {
    const was = JSON.stringify(t.nextSteps);
    const out: NextStep[] = [];
    const ready = t.status !== 'done';
    const shipping = ready && !t.settled && (left.prs.length > 0 || !t.nothingToMerge);
    if (shipping) {
      out.push(...shipSteps({
        prs: left.prs,
        repos: left.repos.map((w) => ({ hosted: this.hosted(t, w), base: w.baseBranch })),
        noPr: this.noPr(t),
        autofixing: (r) => this.prWork.autofixing(r),
      }));
    }
    // Versions up to 0.5.0 could save the app's own fix as the idea, which then showed twice.
    if (t.nextIdea && (mendsPr(t.nextIdea.label) || namesGonePr(t.nextIdea.label, this.prsOf(t)))) delete t.nextIdea;
    if (t.nextIdea) out.push({ ...t.nextIdea });
    const nothingLeft = !shipping || (!left.prs.length && !left.repos.length);
    if (ready && nothingLeft && t.settled?.kind !== 'finished' && !t.report?.incomplete) {
      const made = writtenFiles(t).length > 0;
      if (!out.length && made && !t.settled) {
        const files = this.filesStep(t);
        if (!t.ideasOffered?.includes(sameStep(files.label))) out.push(files);
      }
      out.push(MARK_DONE(made));
    }
    if (out.length) out[0].recommended = true;
    if (out.length) t.nextSteps = out;
    else delete t.nextSteps;
    if (JSON.stringify(t.nextSteps) !== was) this.store.changed();
  }

  /** What to do with files a task made for you, when the agent has no idea of its own: into its repo, or Downloads. */
  private filesStep(t: Task): NextStep {
    const repo = this.noPr(t) ? undefined : t.worktrees.find((w) => !w.inPlace && !w.removed && !w.merged && this.hosted(t, w));
    if (repo) return { label: `Add the files to ${repo.folderName}`, line: 'Puts them on a branch and opens a pull request.' };
    return { label: 'Save the files to Downloads', line: 'Copies them to your Downloads folder.' };
  }

  /**
   * Shows a task's next steps, worked out again: when its turn ends, and each time its pull requests change (checks,
   * auto-merge, autofix, a merge). Never while it works or waits on your answer. force: also when it only just
   * started waiting on you (autofix gave up).
   */
  private async showSteps(t: Task, force = false): Promise<void> {
    const live = () => this.data.tasks.includes(t) && !this.running(t) && !t.question && (t.status === 'ready' || (t.status === 'done' && !!t.routineId) || (t.status === 'needs' && (force || !!t.nextSteps?.length)));
    if (!live()) return;
    const left = t.status === 'done' || t.settled ? { prs: [], repos: [] } : await this.unmerged(t);
    if (live()) this.setSteps(t, left);
  }

  /** A pull request changed: the steps of its tasks, and the idea under the main chat's last reply, are looked at again. */
  private async refreshPrSteps(pr: PullRequest): Promise<void> {
    for (const t of this.data.tasks.filter((x) => prOfTask(pr, x.id))) await this.showSteps(t).catch(() => undefined);
    const m = this.chatNext(pr.projectId);
    if (m?.next?.some((s) => this.goneInChat(pr.projectId, s.label))) {
      delete m.next;
      this.store.changed();
    }
  }

  /** What your message may be answering: what the bot wrote first since its last turn, and the step it offered. */
  private wentFirst(p: Project, mine: Message): string {
    const all = this.data.messages;
    const wrote: string[] = [];
    for (let i = all.indexOf(mine) - 1; i >= 0; i--) {
      const m = all[i];
      if (m.projectId !== p.id || m.taskId || m.threadId || (m.role !== 'assistant' && m.role !== 'user')) continue;
      if (!m.first) break;
      wrote.unshift(m.text);
    }
    const offer = p.offered && sameStep(mine.text) !== sameStep(p.offered) ? offerNote(p.offered) : '';
    return (wrote.length ? wroteFirstNote(wrote) : '') + offer;
  }

  /** Whether a bot may take its quiet look: its AI is connected and its plan isn't nearly used up. */
  private async mayLook(p: Project): Promise<boolean> {
    const agent: AgentId = p.agent || 'claude';
    const u = this.data.usage?.[agent];
    if (this.usage?.limited(agent) || (u?.session?.pct ?? 0) >= 90 || (u?.week?.pct ?? 0) >= 90) return false;
    return !this.agents || this.agents.ready(agent);
  }

  /** The quiet look (go-first.ts): a conversation of its own, as when another bot asks it something, that can only read. */
  private async look(p: Project, prompt: string): Promise<string[]> {
    const agent: AgentId = p.agent || 'claude';
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.lookMs);
    const parts: string[] = [];
    const refused: string[] = [];
    try {
      const reads = [...this.leadTools(p, []), ...this.dataStores.tools(p, () => undefined)].filter((x, i, all) => LOOK_TOOLS.includes(x.name) && all.findIndex((y) => y.name === x.name) === i);
      const apps = Object.entries((await this.mcp?.configsFor(p, 'lead')) || {});
      const gate = (name: string, input: Record<string, unknown>): Permission => {
        const priv = toolHit(name, input || {}, this.leadPrivacyScope(p));
        if (priv) return { allow: false, message: privacyRefusal(priv) };
        if (LOOK_READS.includes(name) || this.mcp?.readsOnly(p, name)) return { allow: true };
        // Some AIs read files with commands: the ones that only look are fine.
        const command = shellCommand(name, input || {});
        if (command !== undefined && checkCommand(command, []).safe) return { allow: true };
        refused.push(name);
        return { allow: false, message: 'This look can only read. Go on without it. If more is needed, offer it to the owner in your message.' };
      };
      const turn = async (words: string, sessionId?: string) => this.runEngine({ projectId: p.id }, {
        role: 'lead',
        oneOff: true,
        agent,
        agentKey: await this.agents?.key(agent),
        prompt: words,
        sessionId,
        attachments: [],
        cwd: this.leadHome(p),
        extraDirs: [...p.folders.slice(1).map((f) => f.path), ...this.uploadsDir(p.id)],
        model: p.model,
        effort: this.chooseModel(agent, p.model, 'medium').effort,
        system: lookSystem(p, this.memory.prompt(p.id), this.chatLines(p.id), reads.map((x) => x.name)) + this.dataStores.promptLines(p.id),
        tools: reads,
        disallowedTools: [],
        // Only Claude asks the app about every call to a connected app. With the others, one that can also change things stays out.
        mcpServers: Object.fromEntries(apps.filter(([key]) => this.mcp!.hasReading(p, key, agent !== 'claude'))),
        apiKey: (this.data.settings?.claudeVia || 'api-key') === 'claude-code' ? undefined : await this.secrets.get('claude'),
        mayStart: (own) => this.mayStart(p, own),
        canUseTool: async (name, input) => gate(name, input),
        // Also before Claude Code's own rules, which a repo's settings can add to.
        preCheck: (name, input) => {
          if (reads.some((x) => name === `mcp__${TOOLS_SERVER}__${x.name}`)) return undefined;
          const r = gate(name, input);
          return r.allow ? undefined : { decision: 'deny', message: r.message };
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
      let res = await turn(prompt);
      // Antigravity ends its turn at a refusal, often in the middle of a sentence: it is sent on, twice at most.
      for (let n = 0; n < 2 && refused.length && res.sessionId && (res.error || !parts.length) && !res.signIn && !abort.signal.aborted; n++) {
        parts.length = 0;
        res = await turn(lookOn([...new Set(refused.splice(0))]), res.sessionId);
      }
      if (res.error) throw new Error(abort.signal.aborted ? 'it took too long' : res.error);
      // Nothing to say is said in a word. No word at all is a look that went wrong.
      if (!parts.some((x) => x.trim())) throw new Error('it ended without a word');
    } finally {
      clearTimeout(timer);
    }
    return parts;
  }

  /** The reply in a project's main chat that carries a suggestion. */
  private chatNext(projectId: string): Message | undefined {
    for (let i = this.data.messages.length - 1; i >= 0; i--) {
      const m = this.data.messages[i];
      if (m.next && m.projectId === projectId) return m;
    }
    return undefined;
  }

  /** The label names a pull request of the project that is merged or closed. Numbers repeat across its repos: an open one counts. */
  private goneInChat(projectId: string, label: string): boolean {
    const prs = this.data.prs.filter((r) => r.projectId === projectId);
    const open = new Set(prs.filter((r) => r.state === 'open').map((r) => r.number));
    return namesGonePr(label, prs.filter((r) => !open.has(r.number)));
  }

  /**
   * A message about to go in a chat: what you write takes away the steps on offer there, and an agent's [!NEXT] block
   * comes out of its words. Its idea is checked and kept beside them, so a chat never shows one the app didn't check.
   */
  private takeSteps(m: Omit<Message, 'id' | 'at'>): Omit<Message, 'id' | 'at'> {
    const asks = steers(m);
    if (!asks && m.role !== 'assistant') return m;
    const t = m.taskId ? this.data.tasks.find((x) => x.id === m.taskId) : undefined;
    const chat = !m.taskId && !m.groupId && !m.threadId;
    if (asks) {
      if (t) this.dropSteps(t);
    }
    const p = chat ? this.data.projects.find((x) => x.id === m.projectId) : undefined;
    if (p) this.passOffer(p, m, asks);
    if (asks) return m;
    const { text, steps } = cutNext(m.text);
    if (!steps.length || !text) return m;
    if (t) t.nextIdea ??= this.ideaOf(t, steps);
    const idea = chat ? pickIdea(steps, (label) => !!p?.ideasOffered?.includes(sameStep(label)) || this.goneInChat(m.projectId, label)) : undefined;
    return { ...m, text, ...(idea ? { next: [idea] } : {}) };
  }

  /**
   * A message goes under the chat's suggestion, so it is over. Unless you said yes, it isn't offered again: you wrote
   * about something else, or a later turn (a job, a look of its own) spoke and you had left it.
   */
  private passOffer(p: Project, m: Omit<Message, 'id' | 'at'>, asks: boolean): void {
    const was = this.chatNext(p.id);
    const label = was?.next?.[0]?.label;
    if (!was || !label) return;
    delete was.next;
    const later = m.first || this.data.messages.slice(this.data.messages.indexOf(was) + 1).some((x) => x.projectId === p.id && !x.taskId && !!x.app);
    if (asks) p.offered = label;
    if (asks ? !saysYes(m.text, label) : later) p.ideasOffered = [...new Set([...(p.ideasOffered || []), sameStep(label)])].slice(-30);
  }

  /** You wrote to the task: its steps go at once, and the idea among them isn't offered again. */
  private dropSteps(t: Task): void {
    const seen = (t.nextSteps || []).filter((s) => !mendsPr(s.label) && pickIdea([s])).map((s) => sameStep(s.label));
    if (seen.length) t.ideasOffered = [...new Set([...(t.ideasOffered || []), ...seen])].slice(-30);
    delete t.nextSteps;
    delete t.nextIdea;
  }

  /** A repo on GitHub or Bitbucket, where a pull request can go. */
  private hosted(t: Task, w: Worktree): boolean {
    return !['none', 'other', undefined].includes(this.store.project(t.projectId).folders.find((f) => f.path === w.folderPath)?.host);
  }

  /** The brief or the owner said no pull request. */
  private noPr(t: Task): boolean {
    return noPrWanted([withoutOutside(t.brief), ...this.data.messages.filter((m) => m.taskId === t.id && steers(m)).map((m) => m.text)]);
  }

  /** The owner wrote to the task since it last finished (at): change notes on that work, so it isn't over. */
  private ownerSince(t: Task, at: number | undefined): boolean {
    return at !== undefined && this.data.messages.some((m) => m.taskId === t.id && steers(m) && m.at > at);
  }

  /** The owner's latest message to the task says it's done (the Mark it done step, or the same in their words). */
  private saidDone(t: Task): boolean {
    const m = this.data.messages.filter((x) => x.taskId === t.id && steers(x)).at(-1);
    return !!m && saysDone(m.app?.words ?? m.text);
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
    t.updatedAt = t.repliedAt = Date.now();
    if (q.kind === 'error' && t.routineId && !this.halted.has(t.id) && !q.text.startsWith('You stopped')) {
      this.routines.recordFinished(t.routineId, t.id, 'failed', undefined, replyText(q.text));
    }
    // A question for you in words, a form or a sign-in: the crew says so in its chat. Command checks and errors stay on the task's row.
    if (q.kind === 'question' || q.kind === 'form' || q.kind === 'computer') this.crewNews(t, 'ask', q.text, question.id);
    this.store.changed();
    return question;
  }

  /**
   * Whether Antigravity may start the programs a folder brings (folder-programs.ts). Those of your own folder start
   * when you told Antigravity to trust it, in a task's copy too while they are the same. Otherwise a task asks you,
   * and your Allow is kept with the project's always-allowed commands; a chat has nowhere to ask.
   */
  private async mayStart(p: Project, own: FolderPrograms, t?: Task): Promise<Permission> {
    const copy = t?.worktrees.find((w) => samePlace(w.path, own.dir));
    const yours = p.folders.find((f) => (copy ? f.path === copy.folderPath : samePlace(f.path, own.dir)));
    const name = copy?.folderName || yours?.name || path.basename(own.dir);
    const rule = programsRule(name, own);
    if (p.allowCommands?.includes(rule)) return { allow: true };
    if (yours && agyTrusts(yours.path) && (!copy || copy.inPlace || folderPrograms([yours.path]).some((x) => x.id === own.id))) return { allow: true };
    if (!t) return { allow: false, message: `${name} brings its own programs, and Antigravity starts them as soon as it opens the folder (${own.files[0]}). Nothing ran. If you trust them, open the folder once with agy in ${isWin ? 'PowerShell' : 'Terminal'} and choose to trust it, then try again. Or use another AI for this chat.` };
    const answer = await this.ask(t, { kind: 'permission', ...programsQuestion(name, own), options: ['Allow', 'Deny'] });
    if (answer === 'Allow') {
      p.allowCommands = [...new Set([...(p.allowCommands || []), rule])];
      this.store.changed();
      return { allow: true };
    }
    // What you wrote instead of tapping waits for the next turn: nobody has read it yet.
    if (answer.startsWith(OWNER_REPLY_PREFIX)) (t.notices ||= []).push('Before this turn could start, the owner wrote: ' + answer.slice(OWNER_REPLY_PREFIX.length));
    return { allow: false, message: `Antigravity can’t open ${name} without starting the programs it brings, and you didn’t allow them. Retry to be asked again, or pick another AI for this task.` };
  }

  /** The app's own rules for a task's tool call. Undefined means they don't decide: you get asked, or in Auto mode the check model decides. */
  private taskRule(t: Task, name: string, input: Record<string, unknown>): PreCheck {
    if (WRITE_TOOLS.includes(name)) {
      const file = String(input.file_path || input.notebook_path || '');
      if (!file) return { decision: 'deny', message: 'Say which file to change.' };
      const abs = path.resolve(t.dir, file);
      if (this.writeRoots(t).some((r) => inside(r, abs))) {
        // A file that names programs for Antigravity to start is a way to run them.
        const runs = t.agent === 'antigravity' && namesPrograms(abs) && (t.readOnly || (this.store.project(t.projectId).commands || DEFAULT_COMMANDS) !== 'all');
        return { decision: runs && !t.allowedTools?.includes(name) ? 'ask' : 'allow' };
      }
      // The owner's own folders change through the task's copy, merged when they're ready.
      if (!t.inPlace && this.store.project(t.projectId).folders.some((f) => inside(f.path, abs))) return { decision: 'deny', message: "Only files inside this task's working folder can change." };
      // Anywhere else asks the owner, in every mode; an earlier "Allow for this task" for that folder covers it.
      return this.privacyRule(t, name, input) || { decision: 'allow' };
    }
    // Going into a folder macOS guards, or changing or running something outside the given folders, asks the owner
    // in every mode, so macOS never pops up unasked and the owner sees where and why.
    const p = this.store.project(t.projectId);
    // Ego Lite's own tools: its everyday calls run without a card in Ego mode, and never while the mode is off
    // (Ego's skill tells agents to prefer it over everything else, so crew reach for it on their own).
    if (egoSkill(name, input)) return this.egoMode(p) ? { decision: 'allow' } : { decision: 'deny', message: EGO_OFF };
    const command = shellCommand(name, input);
    const ego = command !== undefined ? egoCalls(command) : undefined;
    if (ego?.uses && !this.egoMode(p)) return { decision: 'deny', message: EGO_OFF };
    if (ego?.uses) {
      // A new Task Space carries the crew member's name, so the owner sees whose it is (in Ego Lite and in Surfers).
      const bad = misnamedSpaces(command || '', p.name)[0];
      if (bad) return { decision: 'deny', message: `Name the Task Space "${bad.want}" instead of "${bad.name}": every Task Space you open starts with "${spacePrefix(p.name)}", so the owner can tell it's yours. To continue a Space you already have, use its numeric id.` };
      // Driving Ego Lite counts as using its computer: the screen shows Working and "Using Ego Lite".
      t.computerAt = Date.now();
      this.egoSeen.set(p.id, Date.now());
    }
    const priv = this.privacyRule(t, name, input);
    if (priv) return priv;
    if (READ_TOOLS.includes(name)) return { decision: 'allow' };
    if (command !== undefined) {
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
    // What you block or take away counts at once, also over an earlier "Allow for this task".
    const gone = this.mcp?.takenAway(p, name);
    if (gone) return { decision: 'deny', message: gone };
    const m = this.mcp?.ruleFor(p, 'task', name);
    if (m?.rule === 'block') return { decision: 'deny', message: m.why! };
    if (t.allowedTools?.includes(this.mcp?.toolNameNow(name) ?? name)) return { decision: 'allow' };
    if (m?.rule === 'allow') return { decision: 'allow' };
    if (m?.rule === 'ask') return { decision: 'ask' };
    return !t.readOnly && (p.commands || DEFAULT_COMMANDS) === 'all' ? { decision: 'allow' } : undefined;
  }

  private async taskPermission(t: Task, name: string, input: Record<string, unknown>): Promise<Permission> {
    const rule = this.taskRule(t, name, input);
    if (rule?.decision === 'allow') return { allow: true };
    if (rule?.decision === 'deny') return { allow: false, message: rule.message };
    const p = this.store.project(t.projectId);
    const command = shellCommand(name, input);
    const priv = rule?.decision === 'ask' ? this.privacyHit(t, name, input) : undefined;
    if (priv) {
      const answer = await this.ask(t, { kind: 'permission', text: privacyQuestion(priv, typeof input.description === 'string' ? input.description : undefined), options: [ALLOW_FOR_TASK, 'Deny'], detail: command ?? name + ' ' + JSON.stringify(input).slice(0, 300) });
      if (answer.startsWith(OWNER_REPLY_PREFIX)) return { allow: false, message: 'The owner did not allow that and replied instead: ' + answer.slice(OWNER_REPLY_PREFIX.length) };
      if (answer !== ALLOW_FOR_TASK) return { allow: false, message: privacyRefusal(priv) };
      const ok = this.privacyAllowed.get(t.id) || new Set<string>();
      ok.add(priv.label);
      this.privacyAllowed.set(t.id, ok);
      // That answer covers the call itself; the app's other rules still apply, and a risky command still asks.
      const rest = this.taskRule(t, name, input);
      if (rest?.decision === 'deny') return { allow: false, message: rest.message };
      if (command === undefined || !riskOf(command, this.taskPaths(t))) return { allow: true };
    }
    if (command !== undefined) {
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
    // For an app with several accounts, also where it goes: the name is yours, the address is the account's own.
    const place = m ? accountPlace(m.server, this.data.mcpServers || []) : '';
    const detail = label + (place ? ` · ${place}` : '') + ' ' + JSON.stringify(input).slice(0, 300);
    const answer = await this.ask(t, { kind: 'permission', text: 'Use ' + label + '?', options: ['Allow', 'Allow for this task', 'Deny'], detail });
    if (answer.startsWith(OWNER_REPLY_PREFIX)) return { allow: false, message: 'The owner did not allow that and replied instead: ' + answer.slice(OWNER_REPLY_PREFIX.length) };
    if (answer === 'Allow for this task') {
      (t.allowedTools ||= []).push(this.mcp?.toolNameNow(name) ?? name);
      return { allow: true };
    }
    return answer === 'Allow' ? { allow: true } : { allow: false, message: 'The owner said no.' };
  }

  answer(taskId: string, questionId: string, answer: string, files: AttachedFile[] = [], by: SendOpts = {}): void {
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
    const msg = q.kind !== 'permission' ? this.addMessage({ projectId: t.projectId, taskId, ...sentAs(shownText(answer, by.app), by), delivery: liveWaiter ? 'read' : 'queued', ...attachedTo(files) }) : undefined;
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
    } else if (q.kind === 'question') {
      // Nobody is waiting for this answer (the app was closed after the task asked, or the call that asked dropped):
      // it starts a new turn instead.
      this.queueTurn(t, () => this.taskTurn(t, `Earlier you asked the owner: "${q.text}". That turn ended before the answer came. Their answer: ${answer}${attachmentNote(files)}\nCarry on from there.`, files, msg ? [msg] : []));
    }
  }

  sendTask(taskId: string, text: string, from?: string, attachments?: unknown, opts?: SendOpts): void {
    const t = this.store.task(taskId);
    if (t.archived) this.restoreArchived(taskId);
    const files = this.files.resolve(t.projectId, attachments);
    if (!text.trim() && !files.length) throw new HttpError(400, 'Type a message first');
    if (this.seenIdempotencyKey(opts?.idempotencyKey)) return;
    // The main chat's message_task: a note from that crew member, not something you said.
    const app: AppSent | undefined = opts?.app || (from ? { kind: 'note', from, words: text } : undefined);
    const by: SendOpts = { app, scheduled: opts?.scheduled };
    const displayText = shownText(text, app);
    const w = this.waiters.get(taskId);
    if (w && t.question?.kind === 'question') {
      // An answer goes back as the question's result, so files are passed by path only.
      this.answer(taskId, t.question.id, text, files, by);
      return;
    }
    if (w && t.question?.kind === 'permission') {
      // Owner typed a reply instead of tapping Allow/Deny: deny the pending tool and pass their message straight to the agent.
      t.question = undefined;
      t.status = 'working';
      t.line = 'Back to work.';
      this.addMessage({ projectId: t.projectId, taskId, ...sentAs(displayText, by), delivery: 'read', ...attachedTo(files) });
      this.waiters.delete(taskId);
      this.store.changed();
      w.resolve(OWNER_REPLY_PREFIX + text + attachmentNote(files));
      return;
    }
    if (t.busy && this.turnsLeft.has(t.id) && opts?.mode !== 'after' && this.takesMidTurn(t.agent)) {
      this.sayLive('task:' + t.id, { projectId: t.projectId, taskId: t.id }, text, files, { ...opts, app }, displayText);
      return;
    }
    const afterJobs = waitsForJobs(opts);
    if (this.running(t) || (afterJobs && this.jobsOpenIn(t.projectId, t.id))) {
      if (opts?.mode === 'interrupt') {
        this.interjectTask(t, text, files, opts.idempotencyKey, by);
        return;
      }
      this.enqueuePrompt({ projectId: t.projectId, taskId: t.id, text: displayText, ...(app ? { app, ...(displayText !== text ? { prompt: opts?.app ? text : displayText } : {}) } : {}), ...(opts?.scheduled ? { scheduled: opts.scheduled } : {}), ...attachedTo(files), kind: 'next', ...(afterJobs ? { afterJobs } : {}), ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}) });
      return;
    }
    const msg = this.addMessage({ projectId: t.projectId, taskId, ...sentAs(displayText, by), delivery: 'queued', ...attachedTo(files), ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}) });
    if (t.settled && t.status === 'ready' && !files.length && saysDone(text)) {
      // Mark it done on a merged or finished task: nothing for the agent to do, so it resolves without a turn.
      msg.delivery = 'read';
      this.markDone(t, (t.line || '').replace(/[.!]+$/, '').trim() || 'Marked resolved', true);
      return;
    }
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
        await this.taskTurn(t, note + text + attachmentNote(files), files, [msg]);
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
      if (chatShape(p) !== 'plain') this.touch(p, t.title + ' was reopened', t);
      this.store.changed();
      this.queueTurn(t, async () => {
        const note = await this.reopen(t);
        await this.taskTurn(t, note + text + attachmentNote(files), files, [msg]);
      });
      return;
    }
    if (!by.app && (t.status === 'needs' || t.question?.kind === 'form')) this.waitedOnYou.add(t.id);
    // An error, or a question nobody waits for any more (the app was closed after it was asked), is over once you write.
    if (t.question?.kind === 'error' || (t.question && t.question.kind !== 'form' && !w)) t.question = undefined;
    if (t.status === 'ready') this.askedAfterReady.set(t.id, { status: 'ready', line: t.line });
    // A form you haven't sent stays open, so the task still needs you.
    if (t.question?.kind !== 'form') t.status = 'working';
    this.store.changed();
    this.queueTurn(t, () => this.taskTurn(t, text + attachmentNote(files) + whileRunning(this.runningNow(t.projectId, t.id)), files, [msg]));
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
          this.touch(p, chatShape(p) === 'plain' ? 'Asked you ' + n + ' questions' : t.title + ': asked you ' + n + ' questions', t);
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

  // ---------- PR workspace (delegated to pr-workspace.ts) ----------

  taskChanges(taskId: string): Promise<TaskChanges> { return this.prWork.taskChanges(taskId); }
  taskFileDiff(taskId: string, folder: string, file: string): Promise<DiffText> { return this.prWork.taskFileDiff(taskId, folder, file); }
  taskDiffs(taskId: string, folder: string, maxChars?: number): Promise<DiffTexts> { return this.prWork.taskDiffs(taskId, folder, maxChars); }
  prDiffs(prId: string, maxChars?: number): Promise<DiffTexts> { return this.prWork.prDiffs(prId, maxChars); }
  prChanges(prId: string): Promise<RepoChanges & { source: 'copy' | 'host'; files: HostFile[] }> { return this.prWork.prChanges(prId); }
  prFileDiff(prId: string, file: string): Promise<DiffText> { return this.prWork.prFileDiff(prId, file); }
  prDetails(prId: string, fresh = false): Promise<PrDetails> { return this.prWork.prDetails(prId, fresh); }
  prChecks(prId: string): Promise<{ checks: import('../shared/types.js').PrCheck[]; summary: PullRequest['checks']; at: number }> { return this.prWork.prChecks(prId); }
  enableAutoMerge(prId: string, method: MergeMethod = 'squash'): Promise<{ pr: PullRequest; mode: 'host' | 'app' | 'merged'; note: string }> { return this.prWork.enableAutoMerge(prId, method); }
  disableAutoMerge(prId: string): Promise<{ ok: true }> { return this.prWork.disableAutoMerge(prId); }
  prCheckLog(prId: string, job: number): Promise<{ text: string }> { return this.prWork.prCheckLog(prId, job); }
  prRerun(prId: string, job: number): Promise<{ ok: true }> { return this.prWork.prRerun(prId, job); }
  setPrAutofix(prId: string, off: boolean): { note: string } { return this.prWork.setPrAutofix(prId, off); }
  fixPrNow(prId: string): Promise<{ started: boolean }> { return this.prWork.fixPrNow(prId); }
  untrackPr(prId: string): { ok: true } { return this.prWork.untrackPr(prId); }
  linkPrs(t: Task): Promise<void> { return this.prWork.linkPrs(t); }
  private trackedPr(t: Task, folderName: string, branch?: string): PullRequest | undefined { return this.prWork.trackedPr(t, folderName, branch); }
  private autofixPushed(pr: PullRequest): void { this.prWork.autofixPushed(pr); }
  private evaluateAutoMerge(pr: PullRequest): Promise<void> { return this.prWork.evaluateAutoMerge(pr); }
  private considerAutofix(pr: PullRequest, force = false): Promise<boolean> { return this.prWork.considerAutofix(pr, force); }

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
    if (!w.removed) await this.dropCopy(t, w);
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
        errors.push(`Pushed ${w.folderName}, but the app opens GitHub pull requests through the GitHub CLI (gh), which isn't set up: open it at ${pr.url}, or install gh and sign in under Settings, Git (or gh auth login).`);
      }
      this.data.prs.push(pr);
      made.push(pr);
    }
    if (made.length) {
      t.line = made.length === 1 ? 'Pull request opened.' : made.length + ' pull requests opened.';
      p.pending.push(`Pull requests opened for "${t.title}": ${made.map((m) => m.url).join(', ')}`);
      for (const pr of made) this.prLine(pr, true);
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
          await this.dropCopy(t, w);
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
    void this.loosely(this.removeCopies(t).then(() => this.store.changed()));
    const now = Date.now();
    t.status = 'ready';
    t.settled = { kind, at: now };
    t.question = undefined;
    how = how.replace(/[.!]+$/, '');
    t.line = how + '.';
    this.setSteps(t, { prs: [], repos: [] });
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
        t.status === 'working' && !t.question && !t.appStep && !t.waitingFor && !this.starting.has(t.id) && !(t.setup || []).some((s) => s.running) && !this.running(t) && !this.turnsLeft.has(t.id) && !this.jobs.runningFor(t.id).length && !this.checkIns.active(t.id) && !this.reactions.waitsIn(t.id);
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

  /** finished: it became Done by finishing, with nothing to merge. */
  private markDone(t: Task, how: string, finished = false, quiet = false) {
    void this.loosely(this.removeCopies(t).then(() => this.store.changed()));
    // Its temporary files go too, once a turn that is still ending has ended, and the programs it left running among
    // them. Reopened, it gets a fresh scratch folder.
    void this.loosely((this.chains.get('task:' + t.id) || Promise.resolve()).then(() => this.removeScratch(t, () => t.status === 'done')));
    t.status = 'done';
    delete t.reopenedAt;
    delete t.settled;
    t.question = undefined;
    how = how.replace(/[.!]+$/, '');
    t.line = how + '.';
    // A routine's run keeps its idea (it finished by itself); one you closed is over.
    if (finished && t.routineId) this.setSteps(t, { prs: [], repos: [] });
    else {
      delete t.nextSteps;
      delete t.nextIdea;
    }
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
      if (chatShape(p) !== 'plain') this.touch(p, t.title + ': ' + how.toLowerCase(), t);
    }
    // Closing a job is no news in a plain chat: its row goes back to what the crew last said, and stays where it is.
    if (chatShape(p) === 'plain' && !t.threadId) {
      const said = lastSaid(this.data.messages.filter((m) => m.projectId === p.id && !m.taskId && !m.quiet));
      if (said) p.lastLine = replyLine(said);
    }
    this.store.changed();
    this.checkScheduled();
    this.startWaiting();
    if (t.threadId) this.settleThread(t.threadId);
  }

  /** A task ended: its copies go, after its work is saved on its branch. Merged branches go too, unless you keep them. */
  private async removeCopies(t: Task) {
    const p = this.data.projects.find((x) => x.id === t.projectId);
    for (const w of t.worktrees.filter((x) => !x.merged && !x.removed && !x.inPlace)) {
      await saveWork(w, t.title, () => this.whoOf(t.projectId));
      w.branch = (await headBranch(w.path)) || w.branch || t.branch;
      await this.dropCopy(t, w);
      w.removed = true;
      this.unlinkCopy(t, w);
      if (p && !p.keepMergedBranches) await deleteMergedBranchIn(w.folderPath, w.branch, w.baseBranch);
    }
    for (const w of t.worktrees.filter((x) => x.inPlace)) this.unlinkCopy(t, w);
    delete t.overlaps;
    for (const o of this.tasksOf(t.projectId)) if (o.overlaps) o.overlaps = o.overlaps.filter((x) => x.taskId !== t.id);
    for (const o of this.tasksOf(t.projectId)) if (o.overlaps && !o.overlaps.length) delete o.overlaps;
  }

  private async removeScratch(t: Task, still?: () => boolean): Promise<void> {
    await this.scratch.remove(t.id, still).catch((e) => console.error('[scratch]', t.id, e));
  }

  /** Removes a copy. The task's agent may still be open for the next message, with this copy as its folder: it stops first. */
  private async dropCopy(t: Task, w: Worktree) {
    if (t.sessionId) this.engine.release?.(t.sessionId);
    await removeWorktree(w.folderPath, w.path);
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
    if (this.gh && this.engine.kind !== 'fake') me = await new GitHub('gh', isRealGh(this.gh) ? ghPooledFetch(this.gh, this.fx) : ghFetch(this.gh)).me().catch(() => undefined);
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
    clearGitPersonCache();
    this.store.changed({ projects: [p.id] });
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
      for (const pr of matched) this.prWork.clearDetailCache(pr.id);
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

  /** The first round after the app opens looks at every Ready task's steps, so none from before it closed is out of date. */
  private stepsSwept = false;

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
      else if (!this.stepsSwept || t.nextSteps?.some((s) => stepAction(s.label) || /#\d/.test(s.label))) await this.showSteps(t).catch(() => undefined);
    }
    this.stepsSwept = true;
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
      this.prLine(pr);
      await this.refreshPrSteps(pr);
      return;
    }
    const prevChecks = pr.checks;
    const prevMergeable = pr.mergeable;
    const news = prNews(pr, fields.state, fields.checks);
    Object.assign(pr, fields, { updatedAt: Date.now() });
    if (fields.mergeable === undefined) delete pr.mergeable;
    if (news) {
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
      if (t.status === 'done') continue;
      const how = await this.doneBy(t);
      if (how) this.settleBy(t, how);
      else {
        if (news) t.line = news;
      }
    }
    // Passing is no news of its own (it said so up to 14 times in one task): the line only follows it.
    this.prLine(pr, !!news && !(pr.state === 'open' && pr.checks === 'pass'));
    this.store.changed();
    if (pr.state === 'open') await this.evaluateAutoMerge(pr);
    await this.considerAutofix(pr);
    await this.refreshPrSteps(pr);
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
    if (looksSecret(text)) throw new HttpError(400, SECRET_NOTE);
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
    if (looksSecret(text)) throw new HttpError(400, SECRET_NOTE);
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
    // Your words now: an agent leaves them alone until you say something newer.
    n.yours = true;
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

  /** Memory lines of chats saved before 2026-12-31 move to Recent changes (memory-log.ts). */
  private takeMemoryLines(): boolean {
    const { lines, touched } = this.store.takeMemoryLines();
    this.memory.log.add(...entriesOf(lines, this.data.tasks));
    if (touched) this.store.changed();
    return touched;
  }

  /** A put-away task's messages, back in its chat. */
  private restoreArchived(taskId: string): void {
    this.store.restoreArchived(taskId);
    this.takeMemoryLines();
    if (quietOldLines(this.data)) this.store.changed();
  }

  /** What the owner asked to have remembered or forgotten this turn and wasn't, by chat ('lead:<id>', 'task:<id>'). */
  private unsaved = new Map<string, UnsavedNote[]>();

  /** read_memory, search_memory, remember and forget, for leads, bots and tasks. */
  private memoryTools(p: Project, t?: Task): ToolSpec[] {
    const key = t ? 'task:' + t.id : 'lead:' + p.id;
    return this.memory.tools(p, t, {
      unsaved: (u) => this.unsaved.set(key, [...(this.unsaved.get(key) || []).filter((x) => x.kind !== u.kind || x.text !== u.text), u]),
      // It went through on another try: the same words, or for forget (told by id) any note.
      saved: (u) => this.unsaved.set(key, (this.unsaved.get(key) || []).filter((x) => x.kind !== u.kind || (u.kind === 'remember' && noteKey(x.text) !== noteKey(u.text)))),
    });
  }

  /** The turn is over: says what the owner asked memory for and didn't get, where they read that chat. */
  private tellUnsaved(p: Project, t?: Task): void {
    const key = t ? 'task:' + t.id : 'lead:' + p.id;
    const list = this.unsaved.get(key);
    this.unsaved.delete(key);
    if (!list?.length) return;
    const g = t && this.groupOf(t);
    const where = g && t.threadId ? { projectId: g.id, groupId: g.id, threadId: t.threadId } : t && chatShape(p) !== 'plain' ? { projectId: p.id, taskId: t.id } : { projectId: p.id };
    for (const u of list) this.addMessage({ ...where, role: 'system', text: unsavedLine(u) });
  }

  /** read_skill, save_skill and delete_skill for reusable SKILL.md playbooks. */
  private skillTools(p: Project, t?: Task): ToolSpec[] {
    const where = { projectId: p.id, ...(t ? { taskId: t.id } : {}) };
    return this.skills.tools(p, (note) => this.addMessage({ ...where, role: 'system', text: note }));
  }

  private tidying = false;

  /**
   * The weekly clean-up of memory (memory-tidy.ts), one library at a time, looked at every hour. Quiet: it waits while
   * that crew works or its AI is out of usage, and a failed one tries again the next day. Off in Memory, Recent changes.
   */
  async tidyMemory(now = Date.now()): Promise<number> {
    if (this.tidying || this.data.settings?.memoryTidy === false || this.isDraining?.() || !this.data.projects.length) return 0;
    // The shared library is read on the AI of whoever talked with you last.
    const latest = [...this.data.projects].sort((a, b) => (b.lastActivity || 0) - (a.lastActivity || 0))[0];
    const runs = (owner: string) => this.data.projects.find((p) => p.id === owner) || latest;
    const free = (p: Project) => !p.leadBusy && !this.usage?.limited(p.agent || 'claude');
    const job = dueTidy(this.memory, [...this.data.projects.map((p) => p.id), SHARED_MEMORY].filter((o) => free(runs(o))), now);
    if (!job) return 0;
    const p = runs(job.owner);
    this.tidying = true;
    const abort = new AbortController();
    const tooLong = setTimeout(() => abort.abort(), 15 * 60_000);
    tooLong.unref();
    try {
      if (!(await this.canRun(p))) return 0;
      const agent: AgentId = p.agent || 'claude';
      let changes: unknown;
      const res = await this.engine.run({
        role: 'lead',
        oneOff: true,
        agent,
        agentKey: await this.agents?.key(agent),
        prompt: tidyPrompt(this.memory, job),
        cwd: this.leadHome(p),
        extraDirs: [],
        model: p.model,
        effort: 'low',
        system: TIDY_SYSTEM,
        tools: [tidyTool((c) => (changes = c))],
        disallowedTools: [],
        apiKey: (this.data.settings?.claudeVia || 'api-key') === 'claude-code' ? undefined : await this.secrets.get('claude'),
        canUseTool: async () => ({ allow: false, message: 'Only hand over the changes, with tidy_memory.' }),
        mayStart: (own) => this.mayStart(p, own),
        onText: () => {},
        onStep: () => {},
        onTokens: (sessionId, total) => this.usageLog.add(Date.now(), agent, p.id, undefined, turnUse(undefined, sessionId, total)),
        signal: abort.signal,
      });
      if (!Array.isArray(changes)) throw new Error(res.error || 'it handed nothing back');
      const n = applyTidy(this.memory, p, job, changes, 'Weekly clean-up');
      this.memory.log.tidyDone(job.owner, now + TIDY_EVERY, job.files.map((f) => f.id));
      return n;
    } catch (e) {
      console.error('[memory clean-up]', (e as Error).message);
      this.memory.log.tidyDone(job.owner, now + TIDY_RETRY);
      return 0;
    } finally {
      clearTimeout(tooLong);
      this.tidying = false;
    }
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
          oneOff: true,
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
          mayStart: (own) => this.mayStart(p, own),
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
    this.memory.removeByYou(id);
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
    if (t.archived) this.restoreArchived(id);
    t.seenAt = Date.now();
    this.store.changed();
  }

  // ---------- queued prompts & interject (delegated to queue-manager.ts) ----------

  private seenIdempotencyKey(key?: string): boolean { return this.queues.seenIdempotencyKey(key); }
  private enqueuePrompt(item: Omit<QueuedPrompt, 'id' | 'createdAt'>): QueuedPrompt { return this.queues.enqueuePrompt(item); }
  private pauseQueued(projectId: string, taskId?: string): void { this.queues.pauseQueued(projectId, taskId); }
  private drainLeadQueue(p: Project): boolean { return this.queues.drainLeadQueue(p); }
  private drainTaskQueue(t: Task): boolean { return this.queues.drainTaskQueue(t); }
  private interjectLead(p: Project, text: string, files: AttachedFile[], key?: string, by?: SendOpts): void { this.queues.interjectLead(p, text, files, key, by); }
  private interjectTask(t: Task, text: string, files: AttachedFile[], key?: string, by?: SendOpts): void { this.queues.interjectTask(t, text, files, key, by); }
  editQueued(id: string, text: string): QueuedPrompt { return this.queues.editQueued(id, text); }
  cancelQueued(id: string): { ok: true } { return this.queues.cancelQueued(id); }
  sendQueuedNow(id: string): { ok: true } { return this.queues.sendQueuedNow(id); }
  resumeQueue(projectId: string, taskId?: string): { ok: true } { return this.queues.resumeQueue(projectId, taskId); }
  schedulePrompt(input: { projectId: string; taskId?: string; text: string; attachments?: unknown; kind: 'scheduled' | 'after_task' | 'paused'; runAt?: number; afterTaskId?: string }): QueuedPrompt { return this.queues.schedulePrompt(input); }
  checkScheduled(now = Date.now()): void {
    this.queues.checkScheduled(now);
    if (!this.isDraining?.()) this.goFirst.check(now);
  }
  private schedulePromptTool(projectId: string, taskId?: string): ToolSpec {
    return this.queues.schedulePromptTool(projectId, taskId, taskId ? undefined : (a) => this.goFirst.watch(this.store.project(projectId), a));
  }
  checkRoutines(now = Date.now()): void { this.queues.checkRoutines(now); }
  runRoutineNow(id: string): Promise<Task> { return this.queues.runRoutineNow(id); }
  private fireGithubEvent(projectId: string, pr: PullRequest, event: RoutineGithubEvent): void { this.queues.fireGithubEvent(projectId, pr, event); }
  fireWebhook(opts: { token?: string; routineId?: string; event?: string; body?: string }): Promise<{ routineId: string; taskId?: string; skipped?: boolean }> { return this.queues.fireWebhook(opts); }
  private routineTools(p: Project): ToolSpec[] { return this.queues.routineTools(p); }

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
  private async askCrew(asker: Project, where: { taskId?: string }, name: string, question: string): Promise<string> {
    const norm = (x: string) => x.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    const want = norm(String(name || '').replace(/^@/, ''));
    const others = this.data.projects.filter((b) => b.id !== asker.id);
    const target = want ? this.data.projects.find((b) => norm(b.name) === want) || others.find((b) => norm(b.name).startsWith(want)) : undefined;
    if (!target) return `No bot called "${name}" in the crew. The crew: ${others.map((b) => b.name).join(', ') || 'nobody else yet'}.`;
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
        oneOff: true,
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
        mayStart: (own) => this.mayStart(p, own),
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
    const msgs = this.data.messages.filter((m) => m.projectId === projectId && !m.taskId && isSaid(m) && !m.progress && m.text?.trim());
    const lines: string[] = [];
    let size = 0;
    for (let i = msgs.length - 1; i >= 0 && lines.length < 20; i--) {
      const line = (msgs[i].role === 'assistant' ? 'You: ' : saidBy(msgs[i])) + msgs[i].text.trim().replace(/\s+/g, ' ').slice(0, 600);
      if (size + line.length > 8000) break;
      lines.unshift(line);
      size += line.length;
    }
    return lines.join('\n');
  }

  // ---------- groups (delegated to group-orchestrator.ts) ----------

  private get groupList(): Group[] { return this.groups.groupList; }
  private get threadList(): Thread[] { return this.groups.threadList; }
  private group(id: string): Group { return this.groups.group(id); }
  hasGroup(id: string): boolean { return this.groups.hasGroup(id); }
  createGroup(input: { name?: string; about?: string; members?: unknown }): Group { return this.groups.createGroup(input); }
  updateGroup(id: string, patch: { name?: string; about?: string; members?: unknown; pinned?: boolean }): Group { return this.groups.updateGroup(id, patch); }
  deleteGroup(id: string, opts?: { deleteCrew?: string[]; keepHidden?: boolean }): Promise<void> { return this.groups.deleteGroup(id, opts); }
  seenGroup(id: string): void { this.groups.seenGroup(id); }
  seenThread(id: string): void { this.groups.seenThread(id); }
  postInGroup(groupId: string, text: string, attachments?: unknown, models?: unknown, key?: string): Thread {
    const was = key && this.seenIdempotencyKey(key) ? this.data.messages.find((m) => m.idempotencyKey === key) : undefined;
    const thread = was && this.threadList.find((t) => t.id === was.threadId);
    return thread || this.groups.postInGroup(groupId, text, attachments, models, key);
  }
  postInThread(threadId: string, text: string, attachments?: unknown, models?: unknown, key?: string): Message {
    const was = key && this.seenIdempotencyKey(key) ? this.data.messages.find((m) => m.idempotencyKey === key) : undefined;
    return was || this.groups.postInThread(threadId, text, attachments, models, key);
  }
  answerThread(threadId: string, answer: string): Thread { return this.groups.answerThread(threadId, answer); }
  stopThread(threadId: string): void { this.groups.stopThread(threadId); }
  resolveThread(threadId: string): Promise<void> { return this.groups.resolveThread(threadId); }
  private askBot(t: Task, name: string, ask: string): string { return this.groups.askBot(t, name, ask); }
  takeStep(th: Thread, held: { from?: string; to: string; text: string }): boolean { return this.groups.takeStep(th, held); }
  private settleThread(threadId: string): void { this.groups.settleThread(threadId); }
  private threadReply(t: Task, reply?: Message): void { this.groups.threadReply(t, reply); }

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
    if (t.sessionId) this.engine.release?.(t.sessionId);
    for (const w of t.worktrees.filter((x) => !x.merged && !x.removed && !x.inPlace)) await removeWorktree(w.folderPath, w.path);
    // The task folder's entries point at copies or your folders: take the links away before the folder goes.
    for (const w of t.worktrees) this.unlinkCopy(t, w);
    this.removeDir(t.dir);
    void this.loosely(this.removeScratch(t));
    for (const o of this.tasksOf(t.projectId)) {
      if (o.overlaps) o.overlaps = o.overlaps.filter((x) => x.taskId !== t.id);
      if (o.overlaps && !o.overlaps.length) delete o.overlaps;
      if (o.waitingFor === t.id) o.waitingFor = undefined;
    }
    this.data.tasks = this.data.tasks.filter((x) => x.id !== t.id);
    this.store.deleteArchive(t.id);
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
    this.chains.delete('first:' + p.id);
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
    m = this.takeSteps(m);
    const msg = { ...m, id: newId('m'), at: Date.now() };
    if (m.taskId && REPLY_ROLES.has(m.role)) {
      const t = this.data.tasks.find((x) => x.id === m.taskId);
      if (t) t.repliedAt = msg.at;
    }
    const asks = steers(m);
    if (asks && !m.groupId) {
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
    if (asks) {
      let i = -1;
      for (let k = this.data.messages.length - 1; k >= 0; k--) {
        const x = this.data.messages[k];
        if (x.role === 'run' && x.run?.live && x.projectId === m.projectId && x.taskId === m.taskId) {
          i = k;
          break;
        }
      }
      if (i >= 0) {
        const [live] = this.data.messages.splice(i, 1);
        // The job reports it shows go along, so a turn's row and what is in it stay side by side.
        const jobs = this.data.messages.filter((x) => x.app?.job?.runId === live.id);
        if (jobs.length) this.data.messages = this.data.messages.filter((x) => !jobs.includes(x));
        this.data.messages.push(msg, ...jobs, live);
        this.store.changed();
        this.store.keepNow('messages', msg);
        return msg;
      }
    }
    // A card or line made while the agent works (a question to another crew member, a memory line, an artifact, a
    // form) goes above its live run, so the run stays the chat's last item. After the run, it turned on the chat's
    // second working line under the run's own, often with the same words, until the agent's next step.
    if (QUIET_ROLES.has(m.role) && !m.groupId && !m.threadId) {
      let i = -1;
      let later = false;
      for (let k = this.data.messages.length - 1; k >= 0; k--) {
        const x = this.data.messages[k];
        if (x.role === 'run' && x.run?.live && x.projectId === m.projectId && (x.taskId || '') === (m.taskId || '') && !x.groupId && !x.threadId) {
          i = k;
          break;
        }
        if (x.projectId === m.projectId && (x.taskId || '') === (m.taskId || '') && (x.role === 'user' || x.role === 'assistant')) later = true;
      }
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
    if (asks || m.app) this.store.keepNow('messages', msg);
    return msg;
  }

  /** One turn's phases, shown as a message right after what started the turn. */
  private startRun(where: { projectId: string; taskId?: string }): RunTracker {
    const msg = this.addMessage({ ...where, role: 'run', text: '', run: newRun() });
    const tracker = new RunTracker(msg.run!, () => this.store.changed(this.runHints.get(tracker)));
    this.runMessages.set(tracker, msg.id);
    return tracker;
  }

  /** Which of the turn's words show in the chat while it works (telling.ts). */
  private telling(run: RunTracker, where: { projectId: string; taskId?: string }, by: Message['by'], agent: AgentId = 'claude'): Telling {
    const told = new Telling({
      add: (text) => {
        const m = this.addMessage({ ...where, role: 'assistant', text, progress: true, ...(by ? { by } : {}) });
        this.keepRunLast(run);
        return m;
      },
      shown: (m) => this.store.changed({ messages: [m.id], projects: [where.projectId], ...(where.taskId ? { tasks: [where.taskId] } : {}) }),
    }, this.tellAfterMs);
    this.tellings.set(run, told);
    const key = where.taskId ? 'task:' + where.taskId : 'lead:' + where.projectId;
    // Words with its plan right after it read what you wrote are its answer.
    run.onPlan = (say, moved) => void (say.trim() && this.midTurn.said(key, agent) ? told.reply(say.trim()) : told.plan(say, moved));
    return told;
  }
  /** Tests shorten it. */
  tellAfterMs?: number;
  private tellings = new Map<RunTracker, Telling>();

  /** Ends a run; drops it when the turn had nothing to show, like a quick answer. */
  private endRun(tracker: RunTracker, cut?: Run['cut']) {
    const id = this.runMessages.get(tracker);
    this.runMessages.delete(tracker);
    this.tellings.get(tracker)?.end();
    this.tellings.delete(tracker);
    const keep = tracker.end(cut);
    if (!keep && id && !this.data.messages.some((m) => m.app?.job?.runId === id)) {
      // Scan from the end: live runs are almost always near the tail of messages.
      for (let i = this.data.messages.length - 1; i >= 0; i--) {
        if (this.data.messages[i].id === id) {
          this.data.messages.splice(i, 1);
          break;
        }
      }
    }
    this.store.changed(id ? { messages: [id] } : undefined);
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
    await this.updates?.ready(agent);
    this.turnsOn.set(agent, this.turnsOf(agent) + 1);
    this.updates?.turned(agent);
    try {
      return await this.runOn(agent, where, req);
    } finally {
      this.turnsOn.set(agent, this.turnsOf(agent) - 1);
      this.updates?.turned(agent);
    }
  }

  private async runOn(agent: AgentId, where: { projectId: string; taskId?: string }, req: TurnRequest): Promise<TurnResult> {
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
      this.store.changed({ tasks: [t.id] });
    } else {
      const p = this.data.projects.find((x) => x.id === where.projectId);
      if (!p) return;
      if (health) p.leadHealth = health;
      else delete p.leadHealth;
      this.store.changed({ projects: [p.id] });
    }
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
              this.store.changed({ projects: [p.id] });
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
          // The same while one goes on beside it.
          const beside = (where.taskId ? this.jobs.runningFor(where.taskId) : this.jobs.ofChat(where.projectId)).some((j) => j.moved && j.status === 'running');
          if ((toolOpen || beside) && silent < this.watchdogToolMs) return;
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
        // Words that may turn out to be only an emoji (a reaction) wait, so it never flashes as a reply.
        let start: string | undefined = '';
        // The page it is writing for show_artifact, drawn as it comes (page-writing.ts).
        let writing: PageWriting | null = null;
        let page: LiveText['page'] = null;
        const written = () => {
          writing?.end();
          writing = page = null;
          live.page(null);
        };
        try {
          res = await this.runRecorded(where, {
            ...cur,
            onTextDelta: (chunk) => {
              toolOpen = false;
              beat();
              if (start === undefined) live.delta(chunk);
              else {
                start += chunk;
                if (!maybeReaction(start)) {
                  live.delta(start);
                  start = undefined;
                }
              }
              cur.onTextDelta?.(chunk);
            },
            onToolInput: (chunk, tool) => {
              if (tool !== undefined) {
                if (writing) written();
                // Only where the card will be: a chat's own turn.
                if (liveKey && ownToolName(tool) === 'show_artifact') writing = new PageWriting(() => this.streamPage?.() ?? null, (p) => (page = p));
              }
              if (!writing) return;
              writing.feed(chunk);
              if (page) live.page(page);
            },
            onText: (s) => {
              toolOpen = false;
              beat();
              const n = this.data.messages.length;
              start = '';
              cur.onText(s);
              const m = this.data.messages[this.data.messages.length - 1];
              if (this.data.messages.length > n && m?.role === 'assistant' && m.text === s) live.saved(m.id, s);
              else live.clear();
            },
            onStep: (s, tool) => {
              toolOpen = !!tool;
              beat();
              start = '';
              live.clear();
              if (writing) written();
              cur.onStep(s, tool);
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
              if (writing) written();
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
          if (writing) written();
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

  /** Every task run in a project with git folders commits as its Commits as: set in the environment, told in the brief, changeable by a tool. */
  private async withCommitAs(p: Project, req: TurnRequest): Promise<TurnRequest> {
    // Leads never edit files or run git commands, so skip git config spawns, commit brief and tool injection on lead turns.
    if (req.role === 'lead' || !p.folders.some((f) => f.isGit)) return req;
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
        t.line = `${PAUSED_LINE}${AGENTS[agent].label} limit. Picks up at ${resetLabel(until)}.`;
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
